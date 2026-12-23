// Reject metadata and oversized dimensions before forwarding a client-encoded baseline JPEG.
export function checkVoicePhoto(image: string): string {
  const bytes = Buffer.from(image, 'base64')
  const reject = () => {
    throw new Error('Invalid voice photo')
  }
  if (
    bytes.length < 64 ||
    bytes.length > 384000 ||
    bytes.toString('base64') !== image ||
    bytes.readUInt16BE(0) !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  ) {
    reject()
  }
  let dimensions = false
  const keep = [bytes.subarray(0, 2)]
  for (let offset = 2; offset + 4 < bytes.length;) {
    const marker = bytes.readUInt16BE(offset)
    const length = bytes.readUInt16BE(offset + 2)
    if (length < 2 || offset + 2 + length >= bytes.length) {
      reject()
    }
    if (
      marker === 0xffe0 &&
      (length !== 16 || bytes.toString('ascii', offset + 4, offset + 9) !== 'JFIF\0')
    ) {
      reject()
    }
    // Chromium embeds an ICC profile even for generated pixels. Do not forward it.
    if (
      marker === 0xffe2 &&
      length >= 16 &&
      bytes.toString('latin1', offset + 4, offset + 16) === 'ICC_PROFILE\0'
    ) {
      offset += length + 2
      continue
    }
    if (marker === 0xffc0) {
      if (length < 8) {
        reject()
      }
      const h = bytes.readUInt16BE(offset + 5),
        w = bytes.readUInt16BE(offset + 7)
      if (dimensions || !h || !w || Math.max(h, w) > 1280) {
        reject()
      }
      dimensions = true
    } else if (marker === 0xffda && dimensions) {
      for (let i = offset + 2 + length; i < bytes.length - 2; i++) {
        if (bytes[i] === 255 && bytes[i + 1] !== 0 && (bytes[i + 1] < 208 || bytes[i + 1] > 215)) {
          reject()
        }
      }
      return Buffer.concat([...keep, bytes.subarray(offset)]).toString('base64')
    } else if (![0xffe0, 0xffdb, 0xffc4, 0xffdd].includes(marker)) {
      reject()
    }
    if (marker !== 0xffe0) {
      keep.push(bytes.subarray(offset, offset + length + 2))
    }
    offset += 2 + length
  }
  return reject()
}
