import { dirname, join } from 'node:path'
import { TerminalOscCwdTitleScanner } from '../emulation/terminal-osc-cwd-title-scanner'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
type Pointer = number & { readonly native: unique symbol }
type Api = {
  new_term(cols: number, rows: number, limit: number): Pointer | null
  close_term(ptr: Pointer): void
  feed_native(ptr: Pointer, data: Uint8Array, len: number): number
  read_state(ptr: Pointer, data: Uint32Array): number
  preview_term(ptr: Pointer, data: Uint32Array, words: number): number
  compact_term(ptr: Pointer): number
  slice_term(ptr: Pointer, field: number, data: Uint8Array, len: number): number
}
type Ffi = {
  FFIType: Record<'ptr' | 'i32' | 'u32' | 'void' | 'usize', number>
  dlopen(
    path: string,
    symbols: Record<keyof Api, { args: number[]; returns: number }>
  ): { symbols: Api }
}
function bindings() {
  const { dlopen, FFIType: F }: Ffi = require('bun:ffi')

  return dlopen(join(dirname(process.execPath), 'resident.dylib'), {
    new_term: { args: [F.u32, F.u32, F.u32], returns: F.ptr },
    close_term: { args: [F.ptr], returns: F.void },
    feed_native: { args: [F.ptr, F.ptr, F.u32], returns: F.i32 },
    read_state: { args: [F.ptr, F.ptr], returns: F.i32 },
    preview_term: { args: [F.ptr, F.ptr, F.usize], returns: F.i32 },
    compact_term: { args: [F.ptr], returns: F.i32 },
    slice_term: { args: [F.ptr, F.u32, F.ptr, F.usize], returns: F.i32 }
  }).symbols
}
let lib: ReturnType<typeof bindings> | undefined
export class Model {
  readonly t: Pointer
  readonly api: ReturnType<typeof bindings>
  readonly oscText = new TerminalOscCwdTitleScanner()
  partialEscapeTail = ''
  private readonly state = new Uint32Array(21)
  private changed = true
  constructor(
    readonly cols: number,
    readonly rows: number,
    readonly limit: number
  ) {
    this.api = lib ??= bindings()
    const ptr = this.api.new_term(cols, rows, limit)
    if (!ptr) {
      throw new Error('terminal allocation')
    }
    this.t = ptr
  }
  close() {
    this.api.close_term(this.t)
  }
  compact() {
    const r = this.api.compact_term(this.t)
    if (r < 0) {
      throw new Error('page compaction')
    }
    return r
  }
  feed(buf: Uint8Array, n: number) {
    this.changed = true
    return this.api.feed_native(this.t, buf, n)
  }
  // Field order follows read_state in the native adapter.
  stats() {
    if (this.changed) {
      if (this.api.read_state(this.t, this.state)) {
        throw new Error('state read')
      }
      this.changed = false
    }
    return this.state
  }
  grid(data: Uint32Array) {
    const n = this.api.preview_term(this.t, data, data.length)
    if (n < 0 || n > data.length) {
      throw new Error('grid read')
    }
    return n
  }

  get keyboard() {
    return this.stats()[13] & 131071
  }
  get history() {
    return this.stats()[14]
  }
  get primaryTop() {
    return this.stats()[20] === 1
  }
  get top() {
    return this.stats()[15] === 1
  }
  get sync() {
    return this.stats()[10] === 1
  }
  get visible() {
    return this.stats()[9] === 1
  }
  get reportsFocus() {
    return !!(this.stats()[12] & 65536)
  }
  modes() {
    const st = this.stats(),
      alt = !!st[6],
      event = st[12] & 255,
      encoding = (st[12] >>> 8) & 255
    const mouseTrackingMode = (['none', 'x10', 'vt200', 'drag', 'any'] as const)[event] ?? 'none'
    const mode = this.keyboard
    return {
      bracketedPaste: !!st[7],
      mouseTracking: event !== 0,
      mouseTrackingMode,
      sgrMouseMode: encoding === 1,
      sgrMousePixelsMode: encoding === 2,
      applicationCursor: !!st[8] && !alt,
      alternateScreen: alt,
      kittyKeyboardFlags: st[11],
      ...(mode ? { modifyOtherKeys: mode & 65535 } : {})
    }
  }
}
export function wire(s: TerminalSnapshot) {
  return s.scrollbackAnsi + s.rehydrateSequences + s.snapshotAnsi + (s.pendingEscapeTailAnsi ?? '')
}
