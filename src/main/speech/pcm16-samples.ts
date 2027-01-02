export function writePcm16Samples(view: DataView, samples: Float32Array, offset: number): void {
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]))
    const value = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff
    view.setInt16(offset + i * 2, Math.round(value), true)
  }
}

export function encodePcm16Base64(samples: Float32Array): string {
  const bytes = Buffer.alloc(samples.length * 2)
  writePcm16Samples(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), samples, 0)
  return bytes.toString('base64')
}
