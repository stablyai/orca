import { readFileSync } from 'node:fs'

const MACHO_MAGIC_64_LE = 0xfeedfacf
const MACHO_FAT_MAGIC_BE = 0xcafebabe
const MACHO_MH_EXECUTE = 2
const MACHO_LC_SEGMENT_64 = 0x19
const MACHO_CPU_TYPES = { arm64: 0x0100000c, x64: 0x01000007 }
const ELF_ET_EXEC = 2
const ELF_ET_DYN = 3
const ELF_PT_INTERP = 3
const ELF_MACHINES = { arm64: 183, x64: 62, riscv64: 243 }
const PE_MACHINES = { arm64: 0xaa64, x64: 0x8664 }
const PE_IMAGE_FILE_EXECUTABLE_IMAGE = 0x0002
const PE_IMAGE_FILE_DLL = 0x2000

function verifyMacho64Executable(buffer, offset, sliceEnd, expectedCpu, arch) {
  if (offset + 32 > sliceEnd || sliceEnd > buffer.length) {
    throw new Error(`Truncated Mach-O 64-bit header for darwin/${arch}`)
  }
  const magic = buffer.readUInt32LE(offset)
  if (magic !== MACHO_MAGIC_64_LE) {
    throw new Error(`Expected 64-bit little-endian Mach-O for darwin/${arch}`)
  }
  const cpuType = buffer.readUInt32LE(offset + 4)
  if (cpuType !== expectedCpu) {
    throw new Error(
      `Mach-O CPU mismatch for darwin/${arch}: expected 0x${expectedCpu.toString(16)}, got 0x${cpuType.toString(16)}`
    )
  }
  const filetype = buffer.readUInt32LE(offset + 12)
  if (filetype !== MACHO_MH_EXECUTE) {
    throw new Error(
      `Expected Mach-O executable (MH_EXECUTE=2) for darwin/${arch}, got filetype ${filetype}`
    )
  }
  const ncmds = buffer.readUInt32LE(offset + 16)
  const sizeofcmds = buffer.readUInt32LE(offset + 20)
  const cmdsEnd = offset + 32 + sizeofcmds
  if (cmdsEnd > sliceEnd) {
    throw new Error(`Truncated Mach-O load commands for darwin/${arch}`)
  }
  const sliceLen = BigInt(sliceEnd - offset)
  let cursor = offset + 32
  for (let i = 0; i < ncmds; i += 1) {
    if (cursor + 8 > cmdsEnd) {
      throw new Error(`Truncated Mach-O load command ${i} for darwin/${arch}`)
    }
    const cmd = buffer.readUInt32LE(cursor)
    const cmdsize = buffer.readUInt32LE(cursor + 4)
    if (cmdsize < 8 || cursor + cmdsize > cmdsEnd) {
      throw new Error(`Invalid Mach-O load command size (${cmdsize}) for darwin/${arch}`)
    }
    if (cmd === MACHO_LC_SEGMENT_64 && cmdsize >= 56) {
      const fileoff = buffer.readBigUInt64LE(cursor + 40)
      const filesize = buffer.readBigUInt64LE(cursor + 48)
      if (filesize > 0n && fileoff + filesize > sliceLen) {
        throw new Error(`Truncated Mach-O segment data for darwin/${arch}`)
      }
    }
    cursor += cmdsize
  }
}

export function verifyNativeBinaryFormat(bufferOrPath, platform, arch, options = {}) {
  const buffer = typeof bufferOrPath === 'string' ? readFileSync(bufferOrPath) : bufferOrPath
  if (platform === 'darwin') {
    const expectedCpu = MACHO_CPU_TYPES[arch]
    if (!expectedCpu) {
      throw new Error(`Unsupported darwin arch: ${arch}`)
    }
    if (buffer.length < 8) {
      throw new Error(`Truncated Mach-O binary (${buffer.length} bytes)`)
    }
    const magicLe = buffer.readUInt32LE(0)
    if (magicLe === MACHO_MAGIC_64_LE) {
      verifyMacho64Executable(buffer, 0, buffer.length, expectedCpu, arch)
      return
    }
    const magicBe = buffer.readUInt32BE(0)
    if (magicBe === MACHO_FAT_MAGIC_BE && buffer.length >= 8) {
      const count = buffer.readUInt32BE(4)
      for (let i = 0; i < count && 8 + (i + 1) * 20 <= buffer.length; i += 1) {
        if (buffer.readUInt32BE(8 + i * 20) === expectedCpu) {
          const sliceOffset = buffer.readUInt32BE(8 + i * 20 + 8)
          const sliceSize = buffer.readUInt32BE(8 + i * 20 + 12)
          if (sliceSize < 32 || sliceOffset + sliceSize > buffer.length) {
            throw new Error(`Truncated universal Mach-O slice for darwin/${arch}`)
          }
          verifyMacho64Executable(buffer, sliceOffset, sliceOffset + sliceSize, expectedCpu, arch)
          return
        }
      }
      throw new Error(`Universal Mach-O binary does not contain darwin/${arch} slice`)
    }
    throw new Error(
      `Expected Mach-O binary for darwin/${arch}, got magic 0x${magicBe.toString(16)}`
    )
  }

  if (platform === 'linux') {
    const expectedMachine = ELF_MACHINES[arch]
    if (!expectedMachine) {
      throw new Error(`Unsupported linux arch: ${arch}`)
    }
    if (
      buffer.length < 64 ||
      buffer[0] !== 0x7f ||
      buffer[1] !== 0x45 ||
      buffer[2] !== 0x4c ||
      buffer[3] !== 0x46
    ) {
      throw new Error(`Expected ELF binary for linux/${arch}`)
    }
    if (buffer[4] !== 2 || buffer[5] !== 1) {
      throw new Error(`Expected 64-bit little-endian ELF binary for linux/${arch}`)
    }
    const elfType = buffer.readUInt16LE(16)
    const entryPoint = buffer.readBigUInt64LE(24)
    if (elfType !== ELF_ET_EXEC && !(elfType === ELF_ET_DYN && entryPoint !== 0n)) {
      throw new Error(
        `Expected ELF executable (ET_EXEC or PIE with non-zero entry) for linux/${arch}, got e_type=${elfType}, e_entry=0x${entryPoint.toString(16)}`
      )
    }
    const machine = buffer.readUInt16LE(18)
    if (machine !== expectedMachine) {
      throw new Error(
        `ELF machine mismatch for linux/${arch}: expected ${expectedMachine}, got ${machine}`
      )
    }
    const phoff = buffer.readBigUInt64LE(32)
    const phentsize = buffer.readUInt16LE(54)
    const phnum = buffer.readUInt16LE(56)
    const bufLen = BigInt(buffer.length)
    if (phnum > 0 && (phentsize < 56 || phoff + BigInt(phnum) * BigInt(phentsize) > bufLen)) {
      throw new Error(`Truncated ELF program header table for linux/${arch}`)
    }
    let elfInterp = null
    for (let i = 0; i < phnum; i += 1) {
      const entryOff = Number(phoff + BigInt(i) * BigInt(phentsize))
      const pType = buffer.readUInt32LE(entryOff)
      const pOffset = buffer.readBigUInt64LE(entryOff + 8)
      const pFilesz = buffer.readBigUInt64LE(entryOff + 32)
      if (pFilesz > 0n && pOffset + pFilesz > bufLen) {
        throw new Error(`Truncated ELF segment ${i} for linux/${arch}`)
      }
      if (pType === ELF_PT_INTERP && pFilesz > 0n) {
        const start = Number(pOffset)
        const end = start + Number(pFilesz)
        elfInterp = buffer.toString('utf8', start, end).replace(/\0+$/, '')
      }
    }
    if (options.libc === 'musl' && elfInterp && !elfInterp.includes('musl')) {
      throw new Error(
        `ELF dynamic interpreter mismatch for linux/${arch}/musl: binary requires ${elfInterp}`
      )
    }
    if (options.libc === 'glibc' && elfInterp && elfInterp.includes('musl')) {
      throw new Error(
        `ELF dynamic interpreter mismatch for linux/${arch}/glibc: binary requires ${elfInterp}`
      )
    }
    return
  }

  if (platform === 'win32') {
    const expectedMachine = PE_MACHINES[arch]
    if (!expectedMachine) {
      throw new Error(`Unsupported win32 arch: ${arch}`)
    }
    if (buffer.length < 0x40 || buffer[0] !== 0x4d || buffer[1] !== 0x5a) {
      throw new Error(`Expected PE binary for win32/${arch}`)
    }
    const peOffset = buffer.readUInt32LE(0x3c)
    if (
      peOffset + 24 > buffer.length ||
      buffer.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0'
    ) {
      throw new Error(`Invalid PE signature for win32/${arch}`)
    }
    const machine = buffer.readUInt16LE(peOffset + 4)
    if (machine !== expectedMachine) {
      throw new Error(
        `PE machine mismatch for win32/${arch}: expected 0x${expectedMachine.toString(16)}, got 0x${machine.toString(16)}`
      )
    }
    const numberOfSections = buffer.readUInt16LE(peOffset + 6)
    const sizeOfOptionalHeader = buffer.readUInt16LE(peOffset + 20)
    const sectionTableOffset = peOffset + 24 + sizeOfOptionalHeader
    if (sectionTableOffset > buffer.length) {
      throw new Error(`Truncated PE optional header for win32/${arch}`)
    }
    if (sectionTableOffset + numberOfSections * 40 > buffer.length) {
      throw new Error(`Truncated PE section header table for win32/${arch}`)
    }
    const characteristics = buffer.readUInt16LE(peOffset + 22)
    const expectDll = options.peType === 'dll'
    const isDll = (characteristics & PE_IMAGE_FILE_DLL) !== 0
    if ((characteristics & PE_IMAGE_FILE_EXECUTABLE_IMAGE) === 0 || isDll !== expectDll) {
      throw new Error(
        `Expected PE ${expectDll ? 'DLL' : 'executable (not DLL)'} for win32/${arch}, got characteristics 0x${characteristics.toString(16)}`
      )
    }
    for (let i = 0; i < numberOfSections; i += 1) {
      const secOff = sectionTableOffset + i * 40
      const sizeOfRawData = buffer.readUInt32LE(secOff + 16)
      const pointerToRawData = buffer.readUInt32LE(secOff + 20)
      if (
        sizeOfRawData > 0 &&
        pointerToRawData > 0 &&
        pointerToRawData + sizeOfRawData > buffer.length
      ) {
        throw new Error(`Truncated PE section ${i} raw data for win32/${arch}`)
      }
    }
    return
  }

  throw new Error(`Unsupported platform: ${platform}`)
}
