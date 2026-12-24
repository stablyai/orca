export class SixelHandler {}
export default class UnsupportedQoi {
  release() {}
  decode() {
    throw new Error('QOI unavailable on mobile')
  }
}
export function toRGBA8888(r: number, g: number, b: number) {
  return new Uint32Array(Uint8Array.of(r, g, b, 255).buffer)[0]
}
