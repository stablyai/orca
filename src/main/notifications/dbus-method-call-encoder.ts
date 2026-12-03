import { DBUS_TYPE_METHOD_CALL } from './dbus-wire-decoder'

const ZERO_PAD = Buffer.alloc(8)
const NUL_BYTE = Buffer.from([0])

export type DbusMethodCallParams = {
  destination: string
  path: string
  iface: string
  member: string
  signature?: '' | 's' | 'ss' | 'u'
  args?: readonly (string | number)[]
}

function createWriter() {
  const chunks: Buffer[] = []
  let length = 0
  const push = (buf: Buffer): void => {
    if (buf.length > 0) {
      chunks.push(buf)
      length += buf.length
    }
  }
  const align = (n: number): void => push(ZERO_PAD.subarray(0, (n - (length % n)) % n))
  const u32 = (value: number): void => {
    align(4)
    const buf = Buffer.allocUnsafe(4)
    buf.writeUInt32LE(value >>> 0, 0)
    push(buf)
  }
  const str = (value: string): void => {
    const encoded = Buffer.from(value, 'utf8')
    u32(encoded.length)
    push(encoded)
    push(NUL_BYTE)
  }
  const sig = (value: string): void => {
    const encoded = Buffer.from(value, 'ascii')
    push(Buffer.from([encoded.length & 0xff]))
    push(encoded)
    push(NUL_BYTE)
  }
  return { align, u32, str, sig, push, done: (): Buffer => Buffer.concat(chunks, length) }
}

export function encodeDbusMethodCall(serial: number, params: DbusMethodCallParams): Buffer {
  const signature = params.signature ?? ''
  const args = params.args ?? []
  const bodyW = createWriter()
  for (let i = 0; i < signature.length; i += 1) {
    if (signature[i] === 's') {
      bodyW.str(String(args[i]))
    } else if (signature[i] === 'u') {
      bodyW.u32(Number(args[i]))
    } else {
      throw new Error(`Unsupported D-Bus call argument type: ${signature[i]}`)
    }
  }
  const body = bodyW.done()
  const fieldsW = createWriter()
  const entries: readonly (readonly [number, 'o' | 's' | 'g', string])[] = [
    [1, 'o', params.path],
    [2, 's', params.iface],
    [3, 's', params.member],
    [6, 's', params.destination],
    ...(signature.length > 0 ? ([[8, 'g', signature]] as const) : [])
  ]
  for (const [code, typeSig, value] of entries) {
    fieldsW.align(8)
    fieldsW.push(Buffer.from([code]))
    fieldsW.sig(typeSig)
    fieldsW[typeSig === 'g' ? 'sig' : 'str'](value)
  }
  const fields = fieldsW.done()
  const frameW = createWriter()
  frameW.push(Buffer.from([0x6c, DBUS_TYPE_METHOD_CALL, 0, 1]))
  frameW.u32(body.length)
  frameW.u32(serial)
  frameW.u32(fields.length)
  frameW.push(fields)
  frameW.align(8)
  frameW.push(body)
  return frameW.done()
}
