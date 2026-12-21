import type { FileHandle } from 'node:fs/promises'
import { locateMoovBox } from '../../../shared/file-preview/mp4/mp4-boxes'
import { parseMp4Movie } from '../../../shared/file-preview/mp4/mp4-movie-parser'

function layerThreeFrameLength(header: Buffer): number {
  const version = (header[1] >> 3) & 3
  const rate = [44100, 48000, 32000][(header[2] >> 2) & 3]
  const bitrate = (
    version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
  )[header[2] >> 4]
  if (header[0] !== 255 || (header[1] & 0xe6) !== 0xe2 || version === 1 || !rate || !bitrate) {
    return 0
  }
  return Math.floor(((version === 0 ? 288000 : 144000) * bitrate) / rate) + ((header[2] >> 1) & 1)
}

async function isMp3(file: FileHandle, sizeBytes: number) {
  const header = Buffer.alloc(10)
  if ((await file.read(header, 0, 10, 0)).bytesRead !== 10) {
    return false
  }
  let offset = 0
  if (header.toString('ascii', 0, 3) === 'ID3') {
    const size = header.subarray(6, 10)
    if (size.some((byte) => byte > 127)) {
      return false
    }
    offset = 10 + size.reduce((n, byte) => 128 * n + byte, 0)
  }
  // A tag alone is not audio. Check two consecutive MPEG Layer III frames.
  for (let i = 0; i < 2; i++) {
    if ((await file.read(header, 0, 4, offset)).bytesRead !== 4) {
      return false
    }
    const length = layerThreeFrameLength(header)
    if (!length || offset + length > sizeBytes) {
      return false
    }
    offset += length
  }
  return true
}

function waveFrameBytes(fmt: Buffer): number {
  if (fmt.length < 16) {
    return 0
  }
  let tag = fmt.readUInt16LE(0)
  const channels = fmt.readUInt16LE(2)
  const rate = fmt.readUInt32LE(4)
  const align = fmt.readUInt16LE(12)
  const bits = fmt.readUInt16LE(14)
  if (tag === 0xfffe) {
    // WAVEFORMATEXTENSIBLE embeds the codec in the first DWORD of the subtype GUID.
    if (
      fmt.length !== 40 ||
      fmt.readUInt16LE(16) !== 22 ||
      fmt.toString('hex', 28) !== '00001000800000aa00389b71'
    ) {
      return 0
    }
    const valid = fmt.readUInt16LE(18)
    if (!valid || valid > bits) {
      return 0
    }
    tag = fmt.readUInt32LE(24)
  } else if (fmt.length !== 16 && !(fmt.length === 18 && fmt.readUInt16LE(16) === 0)) {
    return 0
  }
  const supported =
    (tag === 1 && [8, 16, 24, 32].includes(bits)) || (tag === 3 && [32, 64].includes(bits))
  return supported &&
    channels &&
    rate &&
    align === (channels * bits) / 8 &&
    fmt.readUInt32LE(8) === rate * align
    ? align
    : 0
}

function isWave(bytes: Buffer, size: number) {
  if (
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.toString('latin1', 8, 12) !== 'WAVE' ||
    bytes.readUInt32LE(4) + 8 !== size
  ) {
    return false
  }
  let frame = 0
  for (let i = 12; i + 8 <= bytes.length;) {
    const tag = bytes.toString('latin1', i, i + 4)
    const length = bytes.readUInt32LE(i + 4)
    i += 8
    if (i + length > size) {
      return false
    }
    if (tag === 'fmt ') {
      if (frame || i + length > bytes.length) {
        return false
      }
      frame = waveFrameBytes(bytes.subarray(i, i + length))
      if (!frame) {
        return false
      }
    }
    if (tag === 'data') {
      return frame > 0 && length > 0 && length % frame === 0
    }
    i += length + (length % 2)
  }
  return false
}

// Only a single logical stream, through its final page. Reject multiplexed or chained Ogg.
async function isOgg(read: (offset: number, length: number) => Promise<Buffer>, size: number) {
  let serial: number | undefined
  let offset = 0
  let page = 0
  let bytes: Buffer = Buffer.alloc(0)
  let base = 0
  while (offset < size) {
    if (offset - base + 290 > bytes.length) {
      bytes = await read(offset, Math.min(65536, size - offset))
      base = offset
    }
    const i = offset - base
    if (
      i + 27 > bytes.length ||
      bytes.toString('latin1', i, i + 5) !== 'OggS\0' ||
      bytes.readUInt32LE(i + 18) !== page++
    ) {
      return false
    }
    serial ??= bytes.readUInt32LE(i + 14)
    if (serial !== bytes.readUInt32LE(i + 14)) {
      return false
    }
    const flags = bytes[i + 5]
    const start = i + 27 + bytes[i + 26]
    if (start > bytes.length) {
      return false
    }
    if (
      !offset &&
      (flags !== 2 ||
        !(
          bytes.toString('latin1', start, start + 8) === 'OpusHead' ||
          bytes.toString('latin1', start, start + 7) === '\x01vorbis'
        ))
    ) {
      return false
    }
    offset = base + start + bytes.subarray(i + 27, start).reduce((n, x) => n + x, 0)
    if (flags & 4) {
      return offset === size && page > 1
    }
  }
  return false
}

// Require a complete track table in the prefix, even for streaming WebM.
function element(b: Buffer, offset: number, end: number) {
  const width = Math.clz32(b[offset]) - 23
  if (width > 4 || offset + width >= b.length) {
    return
  }
  const id = b.readUIntBE(offset, width)
  offset += width
  const length = Math.clz32(b[offset]) - 23
  if (length > 8 || offset + length > b.length) {
    return
  }
  const mask = 255 >> length
  let size = b[offset] & mask
  if (size === mask && b.subarray(offset + 1, offset + length).every((byte) => byte === 255)) {
    // Streaming muxers cannot backfill the Segment or Cluster byte length.
    return id === 0x18538067 || id === 0x1f43b675 ? { id, start: offset + length, end } : undefined
  }
  for (let i = 1; i < length; i++) {
    size = size * 256 + b[offset + i]
  }
  const start = offset + length
  if (start + size <= end) {
    return { id, start, end: start + size }
  }
  return undefined
}

function isAudioWebm(b: Buffer, size: number) {
  const header = element(b, 0, size)
  if (
    header?.id !== 0x1a45dfa3 ||
    !b.subarray(header.start, header.end).includes(Buffer.from('4282847765626d', 'hex'))
  ) {
    return false
  }
  const segment = element(b, header.end, size)
  if (segment?.id !== 0x18538067 || segment.end !== size) {
    return false
  }
  let audio = false
  for (let offset = segment.start; offset < b.length;) {
    const box = element(b, offset, size)
    if (!box) {
      return false
    }
    if (box.id === 0x1f43b675) {
      return audio && box.end > box.start
    }
    if (box.id === 0x1654ae6b) {
      const entry = element(b, box.start, box.end)
      if (audio || entry?.id !== 0xae || entry.end !== box.end || entry.end > b.length) {
        return false
      }
      let codec = false
      for (let i = entry.start; i < entry.end;) {
        const field = element(b, i, entry.end)
        if (!field) {
          return false
        }
        if (field.id === 0x83) {
          if (field.end !== field.start + 1 || b[field.start] !== 2) {
            return false
          }
          audio = true
        }
        if (field.id === 0x86) {
          codec = ['A_OPUS', 'A_VORBIS'].includes(b.toString('latin1', field.start, field.end))
        }
        i = field.end
      }
      if (!codec || !audio) {
        return false
      }
    }
    offset = box.end
  }
  return false
}

export async function matchesAudioFormat(
  file: FileHandle,
  size: number,
  name: string
): Promise<boolean> {
  const read = async (offset: number, length: number) => {
    const bytes = Buffer.alloc(length)
    const result = await file.read(bytes, 0, length, offset)
    return bytes.subarray(0, result.bytesRead)
  }
  const extension = name.split('.').pop()?.toLowerCase()
  if (extension === 'mp3') {
    return isMp3(file, size)
  }
  if (extension === 'ogg') {
    return isOgg(read, size)
  }
  if (extension === 'm4a') {
    const moov = await locateMoovBox(read, size, new AbortController().signal)
    const movie = moov && parseMp4Movie(moov, size)
    return Boolean(movie?.audio && !movie.video)
  }
  const header = await read(0, Math.min(size, 65536))
  return extension === 'wav'
    ? isWave(header, size)
    : extension === 'webm' && isAudioWebm(header, size)
}
