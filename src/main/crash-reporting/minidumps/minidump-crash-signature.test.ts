import { describe, expect, it } from 'vitest'
import { sanitizeCrashReportDetails } from '#shared/crash-reporting/crash-report-redaction'
import { formatCrashReportText } from '#shared/crash-reporting/crash-reporting'
import { minidumpSignatureDetails, parseMinidumpCrashSignature } from './minidump-crash-signature'

const STREAM_TYPE_MODULE_LIST = 4
const STREAM_TYPE_MEMORY_LIST = 5
const STREAM_TYPE_EXCEPTION = 6
const STREAM_TYPE_CRASHPAD_INFO = 0x43500001
const CONTEXT_ARM64_FULL = 0x00400007
const CONTEXT_AMD64_FULL = 0x00100007
const ARM64_CONTEXT_SIZE = 0x390
const ARM64_FP_OFFSET = 0xf0
const ARM64_LR_OFFSET = 0xf8
const ARM64_SP_OFFSET = 0x100
const ARM64_PC_OFFSET = 0x108

// Build real Crashpad layouts with appended regions addressed by RVA.
class MinidumpBuilder {
  private regions: Buffer[] = []
  private cursor = 0

  constructor(private readonly headerAndDirectoryBytes: number) {
    this.cursor = headerAndDirectoryBytes
  }

  append(buf: Buffer): number {
    const rva = this.cursor
    this.regions.push(buf)
    this.cursor += buf.length
    return rva
  }

  get currentRva(): number {
    return this.cursor
  }

  utf8String(value: string): number {
    const data = Buffer.from(value, 'utf8')
    const buf = Buffer.alloc(4 + data.length + 1)
    buf.writeUInt32LE(data.length, 0)
    data.copy(buf, 4)
    return this.append(buf)
  }

  utf16String(value: string): number {
    const data = Buffer.from(value, 'utf16le')
    const buf = Buffer.alloc(4 + data.length + 2)
    buf.writeUInt32LE(data.length, 0)
    data.copy(buf, 4)
    return this.append(buf)
  }

  byteArray(value: string): number {
    const data = Buffer.from(value, 'utf8')
    const buf = Buffer.alloc(4 + data.length)
    buf.writeUInt32LE(data.length, 0)
    data.copy(buf, 4)
    return this.append(buf)
  }

  build(streams: { type: number; size: number; rva: number }[]): Buffer {
    const header = Buffer.alloc(32)
    header.writeUInt32LE(0x504d444d, 0)
    header.writeUInt32LE(0xa793, 4)
    header.writeUInt32LE(streams.length, 8)
    header.writeUInt32LE(32, 12)
    const directory = Buffer.alloc(streams.length * 12)
    streams.forEach((stream, index) => {
      directory.writeUInt32LE(stream.type, index * 12)
      directory.writeUInt32LE(stream.size, index * 12 + 4)
      directory.writeUInt32LE(stream.rva, index * 12 + 8)
    })
    const body = Buffer.concat(this.regions)
    const prefix = Buffer.concat([header, directory])
    expect(prefix.length).toBe(this.headerAndDirectoryBytes)
    return Buffer.concat([prefix, body])
  }
}

function location(size: number, rva: number): Buffer {
  const buf = Buffer.alloc(8)
  buf.writeUInt32LE(size, 0)
  buf.writeUInt32LE(rva, 4)
  return buf
}

const EMPTY_LOCATION = location(0, 0)

type BuiltDump = { dump: Buffer }

type Arm64ContextInput = {
  flags?: number
  fp: bigint
  lr: bigint
  sp?: bigint
  pc: bigint
  size?: number
}

type MemoryRangeInput = {
  start: bigint
  bytes: Buffer
  declaredSize?: number
}

function buildArm64ContextBuffer(input: Arm64ContextInput): Buffer {
  const buf = Buffer.alloc(input.size ?? ARM64_CONTEXT_SIZE)
  buf.writeUInt32LE(input.flags ?? CONTEXT_ARM64_FULL, 0)
  if (buf.length >= ARM64_PC_OFFSET + 8) {
    buf.writeBigUInt64LE(input.fp, ARM64_FP_OFFSET)
    buf.writeBigUInt64LE(input.lr, ARM64_LR_OFFSET)
    buf.writeBigUInt64LE(input.sp ?? input.fp, ARM64_SP_OFFSET)
    buf.writeBigUInt64LE(input.pc, ARM64_PC_OFFSET)
  }
  return buf
}

function buildArm64Stack(
  base: bigint,
  records: { offset: number; prevFp: bigint; savedLr: bigint }[],
  totalSize = 0x2000
): MemoryRangeInput {
  const bytes = Buffer.alloc(totalSize)
  for (const record of records) {
    bytes.writeBigUInt64LE(record.prevFp, record.offset)
    bytes.writeBigUInt64LE(record.savedLr, record.offset + 8)
  }
  return { start: base, bytes }
}

// Chromium crash keys are module-level MinidumpAnnotation objects.
function buildDump(options: {
  annotations?: Record<string, string>
  simpleAnnotations?: Record<string, string>
  exception?: { code: number; address: bigint; threadContext?: Buffer }
  modules?: { base: bigint; size: number; name: string }[]
  memoryRanges?: MemoryRangeInput[]
}): BuiltDump {
  const streamCount =
    1 +
    (options.exception ? 1 : 0) +
    (options.modules && options.modules.length > 0 ? 1 : 0) +
    (options.memoryRanges && options.memoryRanges.length > 0 ? 1 : 0)
  const builder = new MinidumpBuilder(32 + streamCount * 12)
  const streams: { type: number; size: number; rva: number }[] = []

  const annotationEntries = Object.entries(options.annotations ?? {})
  const annotationRecords = annotationEntries.map(([name, value]) => ({
    nameRva: builder.utf8String(name),
    valueRva: builder.byteArray(value)
  }))
  const annotationListBuf = Buffer.alloc(4 + annotationRecords.length * 12)
  annotationListBuf.writeUInt32LE(annotationRecords.length, 0)
  annotationRecords.forEach((record, index) => {
    const at = 4 + index * 12
    annotationListBuf.writeUInt32LE(record.nameRva, at)
    annotationListBuf.writeUInt16LE(1, at + 4) // kString
    annotationListBuf.writeUInt16LE(0, at + 6)
    annotationListBuf.writeUInt32LE(record.valueRva, at + 8)
  })
  const annotationListRva = builder.append(annotationListBuf)

  const simpleEntries = Object.entries(options.simpleAnnotations ?? {})
  const simplePairs = simpleEntries.map(([key, value]) => ({
    keyRva: builder.utf8String(key),
    valueRva: builder.utf8String(value)
  }))
  const simpleBuf = Buffer.alloc(4 + simplePairs.length * 8)
  simpleBuf.writeUInt32LE(simplePairs.length, 0)
  simplePairs.forEach((pair, index) => {
    simpleBuf.writeUInt32LE(pair.keyRva, 4 + index * 8)
    simpleBuf.writeUInt32LE(pair.valueRva, 4 + index * 8 + 4)
  })
  const simpleRva = builder.append(simpleBuf)

  // MinidumpModuleCrashpadInfo (version, list_annotations, simple, objects).
  const moduleInfoBuf = Buffer.concat([
    (() => {
      const v = Buffer.alloc(4)
      v.writeUInt32LE(1, 0)
      return v
    })(),
    EMPTY_LOCATION,
    EMPTY_LOCATION,
    location(annotationListBuf.length, annotationListRva)
  ])
  const moduleInfoRva = builder.append(moduleInfoBuf)

  const moduleLinkBuf = Buffer.alloc(4 + 12)
  moduleLinkBuf.writeUInt32LE(1, 0)
  moduleLinkBuf.writeUInt32LE(0, 4) // minidump module index
  moduleLinkBuf.writeUInt32LE(moduleInfoBuf.length, 8)
  moduleLinkBuf.writeUInt32LE(moduleInfoRva, 12)
  const moduleLinkRva = builder.append(moduleLinkBuf)

  const crashpadInfoBuf = Buffer.concat([
    (() => {
      const v = Buffer.alloc(4 + 16 + 16)
      v.writeUInt32LE(1, 0)
      return v
    })(),
    location(simpleBuf.length, simpleRva),
    location(moduleLinkBuf.length, moduleLinkRva)
  ])
  const crashpadInfoRva = builder.append(crashpadInfoBuf)
  streams.push({
    type: STREAM_TYPE_CRASHPAD_INFO,
    size: crashpadInfoBuf.length,
    rva: crashpadInfoRva
  })

  if (options.modules && options.modules.length > 0) {
    const nameRvas = options.modules.map((module) => builder.utf16String(module.name))
    const listBuf = Buffer.alloc(4 + options.modules.length * 108)
    listBuf.writeUInt32LE(options.modules.length, 0)
    options.modules.forEach((module, index) => {
      const at = 4 + index * 108
      listBuf.writeBigUInt64LE(module.base, at)
      listBuf.writeUInt32LE(module.size, at + 8)
      listBuf.writeUInt32LE(nameRvas[index], at + 20)
    })
    streams.push({
      type: STREAM_TYPE_MODULE_LIST,
      size: listBuf.length,
      rva: builder.append(listBuf)
    })
  }

  if (options.exception) {
    const exceptionBuf = Buffer.alloc(168)
    exceptionBuf.writeUInt32LE(1234, 0) // ThreadId
    exceptionBuf.writeUInt32LE(options.exception.code, 8)
    exceptionBuf.writeBigUInt64LE(options.exception.address, 24)
    if (options.exception.threadContext) {
      const contextRva = builder.append(options.exception.threadContext)
      exceptionBuf.writeUInt32LE(options.exception.threadContext.length, 160)
      exceptionBuf.writeUInt32LE(contextRva, 164)
    }
    streams.push({
      type: STREAM_TYPE_EXCEPTION,
      size: exceptionBuf.length,
      rva: builder.append(exceptionBuf)
    })
  }

  if (options.memoryRanges && options.memoryRanges.length > 0) {
    const listBuf = Buffer.alloc(4 + options.memoryRanges.length * 16)
    listBuf.writeUInt32LE(options.memoryRanges.length, 0)
    let nextDataRva = builder.currentRva + listBuf.length
    options.memoryRanges.forEach((range, index) => {
      const at = 4 + index * 16
      listBuf.writeBigUInt64LE(range.start, at)
      listBuf.writeUInt32LE(range.declaredSize ?? range.bytes.length, at + 8)
      listBuf.writeUInt32LE(nextDataRva, at + 12)
      nextDataRva += range.bytes.length
    })
    streams.push({
      type: STREAM_TYPE_MEMORY_LIST,
      size: listBuf.length,
      rva: builder.append(listBuf)
    })
    for (const range of options.memoryRanges) {
      builder.append(range.bytes)
    }
  }

  return { dump: builder.build(streams) }
}

const FATAL_LINE =
  '[8104:1234:0815/143022.123456:FATAL:render_frame_impl.cc(4821)] Check failed: !is_detached_.'

const ELECTRON_43_CHECK_LINE =
  '[29136:0815/232206.330:ERROR:third_party\\blink\\common\\chrome_debug_urls.cc:180] Intentionally causing CHECK because user navigated to chrome://checkcrash/'

const ELECTRON_FRAMEWORK_PATH =
  '/Users/alice/Applications/Orca.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework'

const MACOS_ARM64_MODULES = [
  { base: 0x180000000n, size: 0x40000, name: '/usr/lib/system/libsystem_kernel.dylib' },
  { base: 0x180050000n, size: 0x20000, name: '/usr/lib/system/libsystem_pthread.dylib' },
  { base: 0x180100000n, size: 0x100000, name: '/usr/lib/system/libsystem_c.dylib' },
  { base: 0x104000000n, size: 0x10000000, name: ELECTRON_FRAMEWORK_PATH }
]

describe('parseMinidumpCrashSignature', () => {
  it('names the failing CHECK from the LOG_FATAL annotation', async () => {
    const { dump } = buildDump({
      annotations: { LOG_FATAL: FATAL_LINE, ptype: 'renderer' }
    })

    const signature = await parseMinidumpCrashSignature(dump)

    expect(signature?.checkMessage).toBe(FATAL_LINE)
    expect(signature?.checkFile).toBe('render_frame_impl.cc')
    expect(signature?.checkLine).toBe(4821)
    expect(signature?.processType).toBe('renderer')
  })

  it('recovers a CHECK line from Electron 43 dump memory without LOG_FATAL', async () => {
    const { dump } = buildDump({ annotations: { ptype: 'renderer' } })
    const dumpWithMemory = Buffer.concat([
      dump,
      Buffer.from(`\0${ELECTRON_43_CHECK_LINE}\0`, 'utf8')
    ])

    const signature = await parseMinidumpCrashSignature(dumpWithMemory)

    expect(signature?.checkMessage).toBe(ELECTRON_43_CHECK_LINE)
    expect(signature?.checkFile).toBe('chrome_debug_urls.cc')
    expect(signature?.checkLine).toBe(180)
    expect(signature?.processType).toBe('renderer')
  })

  it('extracts AXObject-DirtyReason and drops non-allowlisted Crashpad annotations', async () => {
    const { dump } = buildDump({
      annotations: {
        ptype: 'renderer',
        'AXObject-DirtyReason': '27',
        'non-allowlisted-key': 'do-not-capture'
      }
    })

    const signature = await parseMinidumpCrashSignature(dump)

    expect(signature?.annotations).toEqual({
      ptype: 'renderer',
      'AXObject-DirtyReason': '27'
    })
    const details = signature ? minidumpSignatureDetails(signature) : undefined
    expect(details?.minidumpAnnotation_AXObject_DirtyReason).toBe('27')
    expect(details?.minidumpAnnotation_non_allowlisted_key).toBeUndefined()
  })

  it('extracts Chromium OOM Crashpad annotations and drops non-allowlisted keys', async () => {
    const { dump } = buildDump({
      annotations: {
        ptype: 'renderer',
        'v8-oom-location': 'CALL_AND_RETRY_LAST',
        'v8-oom-detail': 'Allocation failed - JavaScript heap out of memory',
        'page-allocator-mapped-size': '4294967296',
        'non-allowlisted-key': 'do-not-capture'
      }
    })

    const signature = await parseMinidumpCrashSignature(dump)

    expect(signature?.annotations).toEqual({
      ptype: 'renderer',
      'v8-oom-location': 'CALL_AND_RETRY_LAST',
      'v8-oom-detail': 'Allocation failed - JavaScript heap out of memory',
      'page-allocator-mapped-size': '4294967296'
    })
    const details = signature ? minidumpSignatureDetails(signature) : undefined
    expect(details?.minidumpAnnotation_v8_oom_location).toBe('CALL_AND_RETRY_LAST')
    expect(details?.minidumpAnnotation_v8_oom_detail).toBe(
      'Allocation failed - JavaScript heap out of memory'
    )
    expect(details?.minidumpAnnotation_page_allocator_mapped_size).toBe('4294967296')
    expect(details?.minidumpAnnotation_non_allowlisted_key).toBeUndefined()
  })

  it('unwinds ARM64 caller frames with PAC stripping and path redaction', async () => {
    const stackBase = 0x16fdff000n
    const { dump } = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(stackBase, [
          // PAC-signed saved LR inside libsystem_c.dylib (arm64e) -> call site +0x7a120.
          { offset: 0x0, prevFp: stackBase + 0x40n, savedLr: 0x3a1000018017a124n },
          { offset: 0x40, prevFp: stackBase + 0x90n, savedLr: 0x104a12c84n },
          { offset: 0x90, prevFp: 0n, savedLr: 0x104a0f118n }
        ])
      ],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          // Leaf syscall __pthread_kill leaves caller in PAC-signed LR -> call site +0x6b20.
          lr: 0x6b2f000180056b24n,
          pc: 0x180000c20n
        })
      }
    })

    const signature = await parseMinidumpCrashSignature(dump)
    expect(signature).not.toBeNull()
    if (!signature) {
      throw new Error('Expected parsed ARM64 minidump signature')
    }

    expect(signature.faultingModule).toBe('libsystem_kernel.dylib')
    expect(signature.faultingModuleOffset).toBe('0xc20')
    expect(signature.callerFrames).toEqual([
      'libsystem_pthread.dylib+0x6b20',
      'libsystem_c.dylib+0x7a120',
      'Electron Framework+0xa12c80',
      'Electron Framework+0xa0f114'
    ])

    const details = sanitizeCrashReportDetails({
      ...minidumpSignatureDetails(signature),
      minidumpPath: '/Users/alice/Library/Application Support/Orca/Crashpad/completed/sample.dmp'
    })
    expect(details.minidumpPath).toBe('[redacted-path]')
    expect(details.minidumpCallerStack).toBe(
      'libsystem_pthread.dylib+0x6b20, libsystem_c.dylib+0x7a120, Electron Framework+0xa12c80, Electron Framework+0xa0f114'
    )
    expect(String(details.minidumpCallerStack)).not.toContain('alice')

    const formatted = formatCrashReportText({
      id: '00000000-0000-4000-8000-000000000001',
      createdAt: '2026-12-31T00:00:00.000Z',
      status: 'pending',
      source: 'renderer',
      processType: 'renderer',
      reason: 'crashed',
      exitCode: 6,
      appVersion: '1.4.329',
      platform: 'darwin',
      osRelease: '27.3.0',
      arch: 'arm64',
      electronVersion: '45.8.2',
      chromeVersion: '156.0.8078.159',
      details
    })
    expect(formatted).toContain('Faulting module: libsystem_kernel.dylib+0xc20')
    expect(formatted).toContain(
      'Caller stack: libsystem_pthread.dylib+0x6b20, libsystem_c.dylib+0x7a120, Electron Framework+0xa12c80, Electron Framework+0xa0f114'
    )
  })

  it('deduplicates LR when a framed function already saved LR at fp+8', async () => {
    const stackBase = 0x16fdff000n
    const { dump } = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(stackBase, [
          { offset: 0x0, prevFp: stackBase + 0x30n, savedLr: 0x104a12c84n },
          { offset: 0x30, prevFp: 0n, savedLr: 0x104a0f118n }
        ])
      ],
      exception: {
        code: 6,
        address: 0x104001234n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x104a12c84n,
          pc: 0x104001234n
        })
      }
    })

    const signature = await parseMinidumpCrashSignature(dump)

    expect(signature?.callerFrames).toEqual([
      'Electron Framework+0xa12c80',
      'Electron Framework+0xa0f114'
    ])
  })

  it('stops safely on cyclic, oversized-stride, unaligned, and truncated FP chains', async () => {
    const stackBase = 0x16fdff000n

    const cyclic = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(stackBase, [
          { offset: 0x0, prevFp: stackBase + 0x20n, savedLr: 0x104a12c84n },
          { offset: 0x20, prevFp: stackBase, savedLr: 0x104a0f118n }
        ])
      ],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x104a12c84n,
          pc: 0x180000c20n
        })
      }
    })
    expect((await parseMinidumpCrashSignature(cyclic.dump))?.callerFrames).toEqual([
      'Electron Framework+0xa12c80',
      'Electron Framework+0xa0f114'
    ])

    const oversizedStride = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(stackBase, [
          { offset: 0x0, prevFp: stackBase + 0x200000n, savedLr: 0x104a12c84n }
        ]),
        buildArm64Stack(stackBase + 0x200000n, [{ offset: 0x0, prevFp: 0n, savedLr: 0x104a0f118n }])
      ],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x104a12c84n,
          pc: 0x180000c20n
        })
      }
    })
    expect((await parseMinidumpCrashSignature(oversizedStride.dump))?.callerFrames).toEqual([
      'Electron Framework+0xa12c80'
    ])

    const unaligned = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(stackBase, [{ offset: 0x0, prevFp: 0n, savedLr: 0x104a12c84n }], 0x40)
      ],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase + 4n,
          lr: 0x180056b24n,
          pc: 0x180000c20n
        })
      }
    })
    expect((await parseMinidumpCrashSignature(unaligned.dump))?.callerFrames).toEqual([
      'libsystem_pthread.dylib+0x6b20'
    ])

    const fullTwoFrames = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [
        buildArm64Stack(
          stackBase,
          [
            { offset: 0x0, prevFp: stackBase + 0x20n, savedLr: 0x104a12c84n },
            { offset: 0x20, prevFp: 0n, savedLr: 0x104a0f118n }
          ],
          0x40
        )
      ],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x104a12c84n,
          pc: 0x180000c20n
        })
      }
    })
    // Truncate the tail memory range before the second frame record at +0x20.
    const truncatedAtSecondFrame = fullTwoFrames.dump.subarray(0, -0x20)
    expect((await parseMinidumpCrashSignature(truncatedAtSecondFrame))?.callerFrames).toEqual([
      'Electron Framework+0xa12c80'
    ])
  })

  it('keeps an address at a module base inside that module instead of crossing back', async () => {
    const stackBase = 0x16fdff000n
    const adjacentModules = [
      { base: 0x100000000n, size: 0x10000, name: '/usr/lib/libfirst.dylib' },
      { base: 0x100010000n, size: 0x10000, name: '/usr/lib/libsecond.dylib' }
    ]
    const { dump } = buildDump({
      annotations: { ptype: 'renderer' },
      modules: adjacentModules,
      memoryRanges: [
        buildArm64Stack(stackBase, [{ offset: 0x0, prevFp: 0n, savedLr: 0x100010000n }], 0x40)
      ],
      exception: {
        code: 6,
        address: 0x100000100n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x100010000n,
          pc: 0x100000100n
        })
      }
    })

    expect((await parseMinidumpCrashSignature(dump))?.callerFrames).toEqual(['libsecond.dylib+0x0'])
  })

  it('caps ARM64 caller frames at 12 without redaction truncation and ignores AMD64', async () => {
    const stackBase = 0x16fdff000n
    const records = Array.from({ length: 20 }, (_, index) => ({
      offset: index * 0x20,
      prevFp: index === 19 ? 0n : stackBase + BigInt((index + 1) * 0x20),
      savedLr: 0x104100004n + BigInt(index * 0x100)
    }))
    const deep = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [buildArm64Stack(stackBase, records)],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          fp: stackBase,
          lr: 0x104100004n,
          pc: 0x180000c20n
        })
      }
    })

    const signature = await parseMinidumpCrashSignature(deep.dump)
    expect(signature).not.toBeNull()
    if (!signature) {
      throw new Error('Expected parsed deep ARM64 minidump signature')
    }
    expect(signature.callerFrames).toHaveLength(12)
    expect(signature.callerFrames?.[0]).toBe('Electron Framework+0x100000')
    expect(signature.callerFrames?.[11]).toBe('Electron Framework+0x100b00')

    const sanitized = sanitizeCrashReportDetails(minidumpSignatureDetails(signature))
    expect(String(sanitized.minidumpCallerStack).length).toBeGreaterThan(240)
    expect(String(sanitized.minidumpCallerStack)).toContain('Electron Framework+0x100b00')

    const amd64 = buildDump({
      annotations: { ptype: 'renderer' },
      modules: MACOS_ARM64_MODULES,
      memoryRanges: [buildArm64Stack(stackBase, records)],
      exception: {
        code: 6,
        address: 0x180000c20n,
        threadContext: buildArm64ContextBuffer({
          flags: CONTEXT_AMD64_FULL,
          fp: stackBase,
          lr: 0x104100004n,
          pc: 0x180000c20n
        })
      }
    })
    expect((await parseMinidumpCrashSignature(amd64.dump))?.callerFrames).toBeUndefined()
  })
})
