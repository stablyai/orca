import { extname } from 'node:path'
import { MEDIA_FILE_MIME_TYPES } from '#shared/file-preview/media-mime-types'
import { findBox, iterateBoxes } from '#shared/file-preview/mp4/mp4-boxes'

function isWave(bytes: Buffer): boolean {
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') {
    return false
  }
  let format = false
  for (let at = 12; at + 8 <= bytes.length;) {
    const type = bytes.toString('latin1', at, at + 4)
    const length = bytes.readUInt32LE(at + 4)
    at += 8
    if (type === 'data') {
      return (
        format &&
        length > 0 &&
        (length === 0xffffffff ? at < bytes.length : at + length <= bytes.length)
      )
    }
    if (type === 'fmt ' && length >= 16 && at + length <= bytes.length) {
      format = bytes.readUInt16LE(at + 2) > 0 && bytes.readUInt32LE(at + 4) > 0
    }
    at += length + (length % 2)
  }
  return false
}

function isMp3(bytes: Buffer): boolean {
  // Skip the synchsafe ID3v2 tag size. Metadata alone never identifies an MP3.
  let at = 0
  if (bytes.toString('latin1', 0, 3) === 'ID3') {
    if (bytes.length < 10 || bytes.subarray(6, 10).some((byte) => byte > 127)) {
      return false
    }
    at = 10 + bytes.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0)
  }
  if (at + 24 > bytes.length) {
    return false
  }
  const header = bytes.readUInt16BE(at)
  const version = (header >> 3) & 3
  const bitrate = bytes[at + 2] >> 4
  const sampleRate = (bytes[at + 2] >> 2) & 3
  return (
    (header & 0xffe6) === 0xffe2 && version !== 1 && bitrate > 0 && bitrate < 15 && sampleRate !== 3
  )
}

function isOggAudio(bytes: Buffer): boolean {
  if (bytes.length < 28 || bytes.toString('latin1', 0, 5) !== 'OggS\0' || !(bytes[5] & 2)) {
    return false
  }
  const packet = 27 + bytes[26]
  if (!bytes[26] || bytes[27] < 8 || packet + bytes[27] > bytes.length) {
    return false
  }
  const magic = bytes.toString('latin1', packet, packet + 8)
  return magic === 'OpusHead' || magic.startsWith('\x01vorbis') || magic.startsWith('\x7fFLAC')
}

function isFlac(bytes: Buffer): boolean {
  if (
    bytes.length < 44 ||
    bytes.toString('latin1', 0, 4) !== 'fLaC' ||
    (bytes[4] & 127) !== 0 ||
    bytes.readUIntBE(5, 3) !== 34
  ) {
    return false
  }
  // STREAMINFO may be followed by tags, padding or cover art before the first frame.
  for (let at = 4; at + 4 <= bytes.length;) {
    const last = bytes[at] & 128
    at += 4 + bytes.readUIntBE(at + 1, 3)
    if (last) {
      return at + 2 <= bytes.length && (bytes.readUInt16BE(at) & 0xfffe) === 0xfff8
    }
  }
  return false
}

function isAudioMp4(bytes: Buffer): boolean {
  if (bytes.toString('latin1', 4, 8) !== 'ftyp') {
    return false
  }
  const boxes = iterateBoxes(bytes, 0, bytes.length, true)
  const movie = boxes.find((box) => box.type === 'moov')
  if (!movie || !boxes.some((box) => box.type === 'mdat' && box.dataStart < box.end)) {
    return false
  }
  const tracks = iterateBoxes(bytes, movie.dataStart, movie.end).filter(
    (box) => box.type === 'trak'
  )
  return (
    tracks.length > 0 &&
    tracks.every((track) => {
      const media = findBox(bytes, track.dataStart, track.end, 'mdia')
      const handler = media && findBox(bytes, media.dataStart, media.end, 'hdlr')
      return (
        handler &&
        handler.dataStart + 12 <= handler.end &&
        bytes.toString('latin1', handler.dataStart + 8, handler.dataStart + 12) === 'soun'
      )
    })
  )
}

/** Match the extension to the container and audio header. Chromium decides codec support. */
export function visualAudioMimeType(src: string, bytes: Buffer): string | null {
  const extension = extname(src).toLowerCase()
  const mime = MEDIA_FILE_MIME_TYPES[extension]
  switch (extension) {
    case '.wav':
      return isWave(bytes) ? mime : null
    case '.mp3':
      return isMp3(bytes) ? mime : null
    case '.ogg':
      return isOggAudio(bytes) ? mime : null
    case '.m4a':
      return isAudioMp4(bytes) ? mime : null
    case '.flac':
      return isFlac(bytes) ? mime : null
    default:
      return null
  }
}
