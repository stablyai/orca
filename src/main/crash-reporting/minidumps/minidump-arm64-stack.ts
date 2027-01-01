// Unwinds ARM64 frame-pointer chains (x29/x30) from Crashpad minidumps into module+offset frames.

import { findStream, type MinidumpView } from './minidump-stream-reader'

const STREAM_TYPE_MEMORY_LIST = 5
// MINIDUMP_EXCEPTION_STREAM: ThreadId (4) + alignment (4) + MINIDUMP_EXCEPTION (152).
const THREAD_CONTEXT_OFFSET = 8 + 152

// Crashpad MinidumpContextARM64: flags(4), cpsr(4), regs[29](232), fp(8), lr(8), sp(8), pc(8).
const ARM64_CONTEXT_MIN_SIZE = 0x110
const ARM64_CONTEXT_FLAGS_OFFSET = 0x0
const ARM64_FP_OFFSET = 0xf0
const ARM64_LR_OFFSET = 0xf8
const ARM64_PC_OFFSET = 0x108
const CONTEXT_CPU_MASK = 0x80ff0000
const CONTEXT_ARM64 = 0x00400000
const CONTEXT_ARM64_CONTROL_BIT = 0x00000001

// macOS Apple Silicon arm64e system libraries sign LR with PAC bits above the 47-bit user VA.
const ARM64_USER_ADDRESS_MASK = 0x00007fffffffffffn

const MEMORY_DESCRIPTOR_SIZE = 16
const MAX_MEMORY_RANGES = 16_384
const FRAME_RECORD_SIZE = 16
const MAX_CALLER_FRAMES = 12
const MAX_WALK_STEPS = 64
const MAX_FRAME_STEP_BYTES = 1024n * 1024n
const MAX_MODULE_BASENAME_LENGTH = 128

export type MinidumpModuleRecord = {
  readonly base: bigint
  readonly size: number
  readonly name: string
}

type MemoryRange = {
  readonly start: bigint
  readonly end: bigint
  readonly rva: number
}

function sanitizeModuleBasename(modulePath: string): string {
  const separator = Math.max(modulePath.lastIndexOf('/'), modulePath.lastIndexOf('\\'))
  const raw = separator >= 0 ? modulePath.slice(separator + 1) : modulePath
  let cleaned = ''
  let pendingSpace = false
  for (
    let index = 0;
    index < raw.length && cleaned.length < MAX_MODULE_BASENAME_LENGTH;
    index += 1
  ) {
    const code = raw.charCodeAt(index)
    const isWhitespaceOrControl = code <= 0x20 || code === 0x7f
    if (isWhitespaceOrControl) {
      pendingSpace = cleaned.length > 0
      continue
    }
    if (pendingSpace) {
      cleaned += ' '
      pendingSpace = false
      if (cleaned.length >= MAX_MODULE_BASENAME_LENGTH) {
        break
      }
    }
    cleaned += raw[index]
  }
  return cleaned.length > 0 ? cleaned : 'unknown'
}

function stripArm64Pac(address: bigint): bigint {
  return address & ARM64_USER_ADDRESS_MASK
}

function findModule(
  modules: readonly MinidumpModuleRecord[],
  address: bigint
): MinidumpModuleRecord | null {
  for (const module of modules) {
    if (module.size <= 0) {
      continue
    }
    if (address >= module.base && address < module.base + BigInt(module.size)) {
      return module
    }
  }
  return null
}

function formatModuleFrame(module: MinidumpModuleRecord, address: bigint): string {
  return `${sanitizeModuleBasename(module.name)}+0x${(address - module.base).toString(16)}`
}

function resolveCallSite(
  modules: readonly MinidumpModuleRecord[],
  returnAddress: bigint
): string | null {
  const directModule = findModule(modules, returnAddress)
  if (directModule) {
    // Stay inside the matched module instead of crossing into an adjacent preceding module.
    const callSite = returnAddress >= directModule.base + 4n ? returnAddress - 4n : returnAddress
    return formatModuleFrame(directModule, callSite)
  }
  if (returnAddress >= 4n) {
    // Noreturn calls at a module end can leave LR at module.base + module.size.
    const precedingModule = findModule(modules, returnAddress - 4n)
    if (precedingModule) {
      return formatModuleFrame(precedingModule, returnAddress - 4n)
    }
  }
  return null
}

function resolveCallerFrame(
  modules: readonly MinidumpModuleRecord[],
  rawReturnAddress: bigint
): string | null {
  if (rawReturnAddress === 0n) {
    return null
  }
  const direct = resolveCallSite(modules, rawReturnAddress)
  if (direct) {
    return direct
  }
  const stripped = stripArm64Pac(rawReturnAddress)
  if (stripped === rawReturnAddress || stripped === 0n) {
    return null
  }
  return resolveCallSite(modules, stripped)
}

async function readArm64Context(
  view: MinidumpView,
  exceptionRva: number
): Promise<{ fp: bigint; lr: bigint; pc: bigint } | null> {
  const context = await view.location(exceptionRva + THREAD_CONTEXT_OFFSET)
  if (!context || context.size < ARM64_CONTEXT_MIN_SIZE) {
    return null
  }
  const flags = await view.u32(context.rva + ARM64_CONTEXT_FLAGS_OFFSET)
  if (flags === null) {
    return null
  }
  const cpuFlags = (flags & CONTEXT_CPU_MASK) >>> 0
  if (cpuFlags !== CONTEXT_ARM64 || (flags & CONTEXT_ARM64_CONTROL_BIT) === 0) {
    return null
  }
  const [fp, lr, pc] = await Promise.all([
    view.u64(context.rva + ARM64_FP_OFFSET),
    view.u64(context.rva + ARM64_LR_OFFSET),
    view.u64(context.rva + ARM64_PC_OFFSET)
  ])
  if (fp === null || lr === null || pc === null) {
    return null
  }
  return { fp, lr, pc }
}

async function readMemoryRanges(view: MinidumpView): Promise<MemoryRange[]> {
  const stream = await findStream(view, STREAM_TYPE_MEMORY_LIST)
  if (!stream || stream.size < 4) {
    return []
  }
  const count = await view.u32(stream.rva)
  if (count === null || count === 0 || count > MAX_MEMORY_RANGES) {
    return []
  }
  const availableBytes = Math.min(stream.size - 4, Math.max(0, view.byteLength - (stream.rva + 4)))
  const readableCount = Math.min(count, Math.floor(availableBytes / MEMORY_DESCRIPTOR_SIZE))
  if (readableCount === 0) {
    return []
  }
  const table = await view.bytes(
    { rva: stream.rva + 4, size: readableCount * MEMORY_DESCRIPTOR_SIZE },
    MAX_MEMORY_RANGES * MEMORY_DESCRIPTOR_SIZE
  )
  if (!table) {
    return []
  }
  const ranges: MemoryRange[] = []
  for (let index = 0; index < readableCount; index += 1) {
    const offset = index * MEMORY_DESCRIPTOR_SIZE
    const start = table.readBigUInt64LE(offset)
    const size = table.readUInt32LE(offset + 8)
    const rva = table.readUInt32LE(offset + 12)
    if (size === 0 || rva === 0 || rva >= view.byteLength) {
      continue
    }
    const boundedSize = Math.min(size, view.byteLength - rva)
    if (boundedSize < FRAME_RECORD_SIZE) {
      continue
    }
    ranges.push({ start, end: start + BigInt(boundedSize), rva })
  }
  return ranges
}

async function readFrameRecord(
  view: MinidumpView,
  ranges: readonly MemoryRange[],
  fp: bigint,
  cachedRange: MemoryRange | null
): Promise<{ prevFp: bigint; savedLr: bigint; range: MemoryRange } | null> {
  if (fp === 0n || (fp & 0x7n) !== 0n) {
    return null
  }
  const end = fp + BigInt(FRAME_RECORD_SIZE)
  const range =
    cachedRange && fp >= cachedRange.start && end <= cachedRange.end
      ? cachedRange
      : ranges.find((candidate) => fp >= candidate.start && end <= candidate.end)
  if (!range) {
    return null
  }
  const bytes = await view.bytes(
    { rva: range.rva + Number(fp - range.start), size: FRAME_RECORD_SIZE },
    FRAME_RECORD_SIZE
  )
  if (!bytes || bytes.length < FRAME_RECORD_SIZE) {
    return null
  }
  return {
    prevFp: bytes.readBigUInt64LE(0),
    savedLr: bytes.readBigUInt64LE(8),
    range
  }
}

export async function readArm64CallerFrames(
  view: MinidumpView,
  exceptionRva: number,
  modules: readonly MinidumpModuleRecord[]
): Promise<string[]> {
  if (modules.length === 0) {
    return []
  }
  const context = await readArm64Context(view, exceptionRva)
  if (!context) {
    return []
  }
  const ranges = await readMemoryRanges(view)
  const firstRecord =
    ranges.length > 0 ? await readFrameRecord(view, ranges, context.fp, null) : null

  const frames: string[] = []
  const pcStripped = stripArm64Pac(context.pc)
  const lrStripped = stripArm64Pac(context.lr)
  const firstSavedStripped = firstRecord ? stripArm64Pac(firstRecord.savedLr) : 0n
  // Leaf syscalls such as __pthread_kill keep their caller in LR without pushing a frame record
  // (in non-leaf non-abort crashes, LR may reflect a stale link register if it differs from fp+8).
  if (lrStripped !== 0n && lrStripped !== pcStripped && lrStripped !== firstSavedStripped) {
    const lrFrame = resolveCallerFrame(modules, context.lr)
    if (lrFrame) {
      frames.push(lrFrame)
    }
  }

  let currentFp = context.fp
  let currentRecord = firstRecord
  for (let step = 0; step < MAX_WALK_STEPS && frames.length < MAX_CALLER_FRAMES; step += 1) {
    if (!currentRecord) {
      break
    }
    const frame = resolveCallerFrame(modules, currentRecord.savedLr)
    if (frame) {
      frames.push(frame)
    }
    const nextFp = currentRecord.prevFp
    if (nextFp <= currentFp || nextFp - currentFp > MAX_FRAME_STEP_BYTES) {
      break
    }
    currentFp = nextFp
    currentRecord = await readFrameRecord(view, ranges, currentFp, currentRecord.range)
  }

  return frames
}
