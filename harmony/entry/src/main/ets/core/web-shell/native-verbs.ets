import { pasteboard } from '@kit.BasicServicesKit';
import { abilityAccessCtrl } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { fileIo as fs, picker } from '@kit.CoreFileKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { AppContext } from '../app/app-context';
import { JsonObject } from '../transport/rpc-types';
import { encodeBase64 } from '../util/bytes';
import { getBoolean, getNumber, getString } from '../util/json';

export const MEDIA_READ_MAX_BYTES = 393216;
export const MEDIA_MAX_LIVE_HANDLES = 8;
export const MEDIA_MAX_SOURCE_BYTES = 18874368;
export const AUDIO_RING_MAX_BYTES = 160000;
export const AUDIO_MIN_SAMPLE_RATE = 8000;
export const AUDIO_MAX_SAMPLE_RATE = 48000;

export interface NativeVerbHostOptions {
  readStorage: (key: string) => string | null;
}

interface StagedMediaItem {
  handle: string;
  path: string;
  mime: string;
  byteLength: number;
}

function joinPath(base: string, name: string): string {
  return base.endsWith('/') ? base + name : `${base}/${name}`;
}

function stagingDirectory(): string {
  const dir = joinPath(AppContext.filesDir(), 'media-staging');
  try {
    fs.mkdirSync(dir, true);
  } catch {
    // Directory already exists.
  }
  return dir;
}

function mimeFromUri(uri: string): string {
  const withoutQuery = uri.split('?')[0];
  const dot = withoutQuery.lastIndexOf('.');
  if (dot < 0) {
    return 'application/octet-stream';
  }
  const extension = withoutQuery.slice(dot + 1).toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') {
    return 'image/jpeg';
  }
  if (extension === 'png') {
    return 'image/png';
  }
  if (extension === 'webp') {
    return 'image/webp';
  }
  if (extension === 'gif') {
    return 'image/gif';
  }
  if (extension === 'heic' || extension === 'heif') {
    return 'image/heic';
  }
  if (extension === 'mp4') {
    return 'video/mp4';
  }
  if (extension === 'mov') {
    return 'video/quicktime';
  }
  if (extension === 'pdf') {
    return 'application/pdf';
  }
  if (extension === 'txt' || extension === 'log') {
    return 'text/plain';
  }
  if (extension === 'json') {
    return 'application/json';
  }
  if (extension === 'md') {
    return 'text/markdown';
  }
  return 'application/octet-stream';
}

function unlinkQuietly(path: string): void {
  try {
    fs.unlinkSync(path);
  } catch {
    // Ignore missing files.
  }
}

export class NativeVerbHost {
  private readonly options: NativeVerbHostOptions;
  private readonly staged: Map<string, StagedMediaItem> = new Map();
  private stagedCounter: number = 0;

  private capturer: audio.AudioCapturer | null = null;
  private audioChunks: Uint8Array[] = [];
  private audioPendingBytes: number = 0;
  private audioDroppedBytes: number = 0;
  private audioRecording: boolean = false;
  private audioSampleRate: number = 16000;
  private audioQueue: Promise<void> = Promise.resolve();
  private disposed: boolean = false;

  constructor(options: NativeVerbHostOptions) {
    this.options = options;
  }

  async serve(verb: string, params: JsonObject): Promise<Object> {
    if (verb === 'native.clipboard.write') {
      return this.clipboardWrite(params);
    }
    if (verb === 'native.clipboard.read') {
      return this.clipboardRead();
    }
    if (verb === 'native.storage.read') {
      return this.storageRead(params);
    }
    if (verb === 'native.media.pick') {
      return this.mediaPick(params);
    }
    if (verb === 'native.media.read') {
      return this.mediaRead(params);
    }
    if (verb === 'native.media.release') {
      return this.mediaRelease(params);
    }
    if (verb === 'native.media.name') {
      return this.mediaName(params);
    }
    if (verb === 'native.media.skipped') {
      return JSON.parse('{"count":0,"reason":null}') as JsonObject;
    }
    if (verb === 'native.audio.start') {
      return this.audioStart(params);
    }
    if (verb === 'native.audio.read') {
      return this.audioRead(params);
    }
    if (verb === 'native.audio.stop') {
      return this.audioStop();
    }
    throw new Error(`unsupported native verb: ${verb}`);
  }

  dispose(): void {
    this.disposed = true;
    this.stopAudioNow();
    this.staged.forEach((item: StagedMediaItem) => {
      unlinkQuietly(item.path);
    });
    this.staged.clear();
  }

  private clipboardWrite(params: JsonObject): Object {
    const value = getString(params, 'value');
    if (value === null) {
      throw new Error('native.clipboard.write requires a text value');
    }
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, value);
    pasteboard.getSystemPasteboard().setDataSync(data);
    const result: JsonObject = {};
    result['written'] = true;
    return result;
  }

  private clipboardRead(): Object {
    let value = '';
    try {
      const data = pasteboard.getSystemPasteboard().getDataSync();
      const primaryText = data.getPrimaryText();
      if (primaryText !== null && primaryText !== undefined) {
        value = primaryText;
      }
    } catch (error) {
      throw new Error('clipboard read is unavailable: ' + String(error));
    }
    const result: JsonObject = {};
    result['value'] = value;
    return result;
  }

  private storageRead(params: JsonObject): Object {
    const key = getString(params, 'key');
    if (key === null) {
      throw new Error('native.storage.read requires a key');
    }
    const value = this.options.readStorage(key);
    return JSON.parse(`{"value":${JSON.stringify(value)}}`) as JsonObject;
  }

  private nextHandle(): string {
    this.stagedCounter += 1;
    return `m${Date.now().toString(36)}_${this.stagedCounter}`;
  }

  private async pickUris(params: JsonObject): Promise<string[]> {
    const source = getString(params, 'source');
    const multiple = getBoolean(params, 'multiple') === true;
    const room = MEDIA_MAX_LIVE_HANDLES - this.staged.size;
    if (room <= 0) {
      throw new Error('native_media_handle_cap');
    }
    if (source === 'library') {
      const photoPicker = new photoAccessHelper.PhotoViewPicker();
      const options = new photoAccessHelper.PhotoSelectOptions();
      options.MIMEType = photoAccessHelper.PhotoViewMIMETypes.IMAGE_VIDEO_TYPE;
      options.maxSelectNumber = multiple ? room : 1;
      const result = await photoPicker.select(options);
      const uris = result.photoUris;
      if (uris === undefined || uris === null) {
        return [];
      }
      if (!multiple && uris.length > 1) {
        return [uris[0]];
      }
      return uris;
    }
    if (source === 'files') {
      const context = AppContext.uiContext();
      if (context === null) {
        throw new Error('file picker requires an ability context');
      }
      const documentPicker = new picker.DocumentViewPicker(context);
      const options = new picker.DocumentSelectOptions();
      options.maxSelectNumber = multiple ? room : 1;
      const uris = await documentPicker.select(options);
      if (uris === undefined || uris === null) {
        return [];
      }
      if (!multiple && uris.length > 1) {
        return [uris[0]];
      }
      return uris;
    }
    if (source === 'clipboard') {
      return [];
    }
    throw new Error('unknown media source');
  }

  private copyIntoStaging(uri: string, destPath: string, byteLength: number): void {
    const src = fs.openSync(uri, fs.OpenMode.READ_ONLY);
    const dst = fs.openSync(destPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
    try {
      let fileOffset = 0;
      while (fileOffset < byteLength) {
        const want = Math.min(256 * 1024, byteLength - fileOffset);
        const buffer = new ArrayBuffer(want);
        const read = fs.readSync(src.fd, buffer, { offset: fileOffset, length: want });
        if (read <= 0) {
          break;
        }
        const chunk = new ArrayBuffer(read);
        new Uint8Array(chunk).set(new Uint8Array(buffer, 0, read));
        fs.writeSync(dst.fd, chunk);
        fileOffset += read;
      }
    } finally {
      fs.closeSync(src);
      fs.closeSync(dst);
    }
  }

  private async mediaPick(params: JsonObject): Promise<Object> {
    if (this.disposed) {
      throw new Error('native verb host disposed');
    }
    const uris = await this.pickUris(params);
    const room = MEDIA_MAX_LIVE_HANDLES - this.staged.size;
    if (uris.length > room) {
      throw new Error('native_media_handle_cap');
    }
    const source = getString(params, 'source');
    const items: Object[] = [];
    for (let index = 0; index < uris.length; index++) {
      const uri = uris[index];
      let byteLength = 0;
      try {
        const stat = fs.statSync(uri);
        byteLength = stat.size;
      } catch {
        continue;
      }
      if (byteLength <= 0 || byteLength > MEDIA_MAX_SOURCE_BYTES) {
        throw new Error('native_media_too_large');
      }
      const handle = this.nextHandle();
      const path = joinPath(stagingDirectory(), `${handle}.bin`);
      try {
        this.copyIntoStaging(uri, path, byteLength);
      } catch (error) {
        unlinkQuietly(path);
        throw new Error(error instanceof Error ? error.message : String(error));
      }
      let mime = mimeFromUri(uri);
      if (mime === 'application/octet-stream' && source === 'library') {
        mime = 'image/jpeg';
      }
      const item: StagedMediaItem = {
        handle: handle,
        path: path,
        mime: mime,
        byteLength: byteLength
      };
      this.staged.set(handle, item);
      const entry: JsonObject = {};
      entry['handle'] = handle;
      entry['mime'] = mime;
      entry['byteLength'] = byteLength;
      items.push(entry);
    }
    const result: JsonObject = {};
    result['items'] = items;
    return result;
  }

  private async mediaRead(params: JsonObject): Promise<Object> {
    const handle = getString(params, 'handle');
    const offset = getNumber(params, 'offset');
    const length = getNumber(params, 'length');
    if (handle === null || offset === null || length === null) {
      throw new Error('native.media.read requires handle, offset and length');
    }
    if (offset < 0 || length < 1 || length > MEDIA_READ_MAX_BYTES) {
      throw new Error('native.media.read range is invalid');
    }
    const item = this.staged.get(handle);
    if (item === undefined) {
      throw new Error('native_media_unknown_handle');
    }
    const available = Math.max(0, item.byteLength - offset);
    const want = Math.min(length, available);
    if (want === 0) {
      const result: JsonObject = {};
      result['base64'] = '';
      result['eof'] = true;
      return result;
    }
    const file = fs.openSync(item.path, fs.OpenMode.READ_ONLY);
    let bytes: Uint8Array;
    try {
      const buffer = new ArrayBuffer(want);
      const read = fs.readSync(file.fd, buffer, { offset: offset, length: want });
      bytes = new Uint8Array(buffer, 0, read);
    } finally {
      fs.closeSync(file);
    }
    const result: JsonObject = {};
    result['base64'] = encodeBase64(bytes);
    result['eof'] = offset + bytes.byteLength >= item.byteLength;
    return result;
  }

  private async mediaRelease(params: JsonObject): Promise<Object> {
    const handle = getString(params, 'handle');
    if (handle === null) {
      throw new Error('native.media.release requires a handle');
    }
    const item = this.staged.get(handle);
    let released = false;
    if (item !== undefined) {
      this.staged.delete(handle);
      unlinkQuietly(item.path);
      released = true;
    }
    const result: JsonObject = {};
    result['released'] = released;
    return result;
  }

  private async mediaName(params: JsonObject): Promise<Object> {
    const handle = getString(params, 'handle');
    if (handle === null) {
      throw new Error('native.media.name requires a handle');
    }
    const item = this.staged.get(handle);
    if (item === undefined) {
      throw new Error('native_media_unknown_handle');
    }
    const result: JsonObject = {};
    result['name'] = `media-${item.handle}`;
    return result;
  }

  private enqueueAudio<T>(action: () => Promise<T>): Promise<T> {
    const run = this.audioQueue.then(action, action);
    this.audioQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private appendAudio(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) {
      return;
    }
    if (this.audioPendingBytes + bytes.byteLength > AUDIO_RING_MAX_BYTES) {
      this.audioDroppedBytes += bytes.byteLength;
      return;
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    this.audioChunks.push(copy);
    this.audioPendingBytes += bytes.byteLength;
  }

  private drainAudio(maxBytes: number): Uint8Array {
    const taking = Math.min(maxBytes, this.audioPendingBytes);
    const output = new Uint8Array(taking);
    let written = 0;
    while (written < taking) {
      const head = this.audioChunks[0];
      if (head === undefined) {
        break;
      }
      const room = taking - written;
      if (head.byteLength <= room) {
        output.set(head, written);
        written += head.byteLength;
        this.audioChunks.shift();
        continue;
      }
      output.set(head.subarray(0, room), written);
      written += room;
      this.audioChunks[0] = head.subarray(room);
    }
    this.audioPendingBytes -= written;
    return output;
  }

  private stopAudioNow(): void {
    const active = this.capturer;
    this.capturer = null;
    this.audioRecording = false;
    this.audioChunks = [];
    this.audioPendingBytes = 0;
    this.audioDroppedBytes = 0;
    if (active !== null) {
      active.stop().then(
        () => {
          active.release().catch(() => undefined);
        },
        () => {
          active.release().catch(() => undefined);
        }
      );
    }
  }

  private async requestMicPermission(): Promise<string> {
    const context = AppContext.uiContext();
    if (context === null) {
      return 'undetermined';
    }
    try {
      const manager = abilityAccessCtrl.createAtManager();
      const result = await manager.requestPermissionsFromUser(context, ['ohos.permission.MICROPHONE']);
      if (result.authResults.length > 0) {
        if (result.authResults[0] === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED) {
          return 'granted';
        }
        return 'denied';
      }
      return 'undetermined';
    } catch {
      return 'denied';
    }
  }

  private async audioStart(params: JsonObject): Promise<Object> {
    const requestedRate = getNumber(params, 'sampleRate');
    if (
      requestedRate === null ||
      requestedRate < AUDIO_MIN_SAMPLE_RATE ||
      requestedRate > AUDIO_MAX_SAMPLE_RATE
    ) {
      throw new Error('native.audio.start sampleRate is invalid');
    }
    return this.enqueueAudio(async (): Promise<Object> => {
      if (this.disposed) {
        const result: JsonObject = {};
        result['started'] = false;
        result['sampleRate'] = requestedRate;
        result['permission'] = 'undetermined';
        return result;
      }
      this.stopAudioNow();
      const permission = await this.requestMicPermission();
      if (permission !== 'granted') {
        const result: JsonObject = {};
        result['started'] = false;
        result['sampleRate'] = requestedRate;
        result['permission'] = permission;
        return result;
      }
      let actualRate = requestedRate;
      let capturer: audio.AudioCapturer;
      try {
        capturer = await this.createCapturer(actualRate);
      } catch (firstError) {
        if (requestedRate === 16000) {
          throw new Error(firstError instanceof Error ? firstError.message : String(firstError));
        }
        actualRate = 16000;
        capturer = await this.createCapturer(actualRate);
      }
      const activeCapturer = capturer;
      capturer.on('readData', (buffer: ArrayBuffer) => {
        if (this.capturer !== activeCapturer) {
          return;
        }
        this.appendAudio(new Uint8Array(buffer));
      });
      try {
        await capturer.start();
      } catch (error) {
        await capturer.release().catch(() => undefined);
        throw new Error(error instanceof Error ? error.message : String(error));
      }
      this.capturer = capturer;
      this.audioRecording = true;
      this.audioSampleRate = actualRate;
      this.audioChunks = [];
      this.audioPendingBytes = 0;
      this.audioDroppedBytes = 0;
      const result: JsonObject = {};
      result['started'] = true;
      result['sampleRate'] = actualRate;
      result['permission'] = 'granted';
      return result;
    });
  }

  private async createCapturer(sampleRate: number): Promise<audio.AudioCapturer> {
    const streamInfo: audio.AudioStreamInfo = {
      samplingRate: sampleRate,
      channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
      encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW
    };
    const capturerInfo: audio.AudioCapturerInfo = {
      source: audio.SourceType.SOURCE_TYPE_MIC,
      capturerFlags: 0
    };
    const options: audio.AudioCapturerOptions = {
      streamInfo: streamInfo,
      capturerInfo: capturerInfo
    };
    return audio.createAudioCapturer(options);
  }

  private async audioRead(params: JsonObject): Promise<Object> {
    const maxBytes = getNumber(params, 'maxBytes');
    if (maxBytes === null || maxBytes < 1 || maxBytes > AUDIO_RING_MAX_BYTES) {
      throw new Error('native.audio.read maxBytes is invalid');
    }
    if (this.capturer === null) {
      throw new Error('native_audio_not_capturing');
    }
    const drained = this.drainAudio(maxBytes);
    const base64 = encodeBase64(drained);
    const dropped = this.audioDroppedBytes;
    this.audioDroppedBytes = 0;
    const recording = this.audioRecording;
    return JSON.parse(
      `{"base64":${JSON.stringify(base64)},"droppedBytes":${dropped},"recording":${recording},"interruption":null}`
    ) as JsonObject;
  }

  private async audioStop(): Promise<Object> {
    return this.enqueueAudio(async (): Promise<Object> => {
      if (this.capturer === null) {
        const result: JsonObject = {};
        result['stopped'] = false;
        result['base64'] = '';
        result['droppedBytes'] = 0;
        return result;
      }
      const drained = this.drainAudio(AUDIO_RING_MAX_BYTES);
      const base64 = encodeBase64(drained);
      const dropped = this.audioDroppedBytes;
      const active = this.capturer;
      this.capturer = null;
      this.audioRecording = false;
      this.audioChunks = [];
      this.audioPendingBytes = 0;
      this.audioDroppedBytes = 0;
      if (active !== null) {
        try {
          await active.stop();
        } catch {
          // Capture already stopped.
        }
        try {
          await active.release();
        } catch {
          // Capture already released.
        }
      }
      const result: JsonObject = {};
      result['stopped'] = true;
      result['base64'] = base64;
      result['droppedBytes'] = dropped;
      return result;
    });
  }
}
