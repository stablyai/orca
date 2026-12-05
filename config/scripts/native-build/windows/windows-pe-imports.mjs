// Read DLL names directly to avoid parser dependency/supply-chain input for one release check.
const IMPORT_DIRECTORY_INDEX = 1
const DELAY_IMPORT_DIRECTORY_INDEX = 13

export function readPeImportedDllNames(buffer) {
  const peOffset = buffer.readUInt32LE(0x3c)
  if (buffer.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error('Not a PE image')
  }
  const sectionCount = buffer.readUInt16LE(peOffset + 6)
  const optionalHeaderSize = buffer.readUInt16LE(peOffset + 20)
  const optionalHeader = peOffset + 24
  const isPe32Plus = buffer.readUInt16LE(optionalHeader) === 0x20b
  const imageBase32 = isPe32Plus ? 0 : buffer.readUInt32LE(optionalHeader + 28)
  const directoryCount = buffer.readUInt32LE(optionalHeader + (isPe32Plus ? 108 : 92))
  const dataDirectories = optionalHeader + (isPe32Plus ? 112 : 96)
  const importRva =
    directoryCount > IMPORT_DIRECTORY_INDEX
      ? buffer.readUInt32LE(dataDirectories + IMPORT_DIRECTORY_INDEX * 8)
      : 0
  const delayImportRva =
    directoryCount > DELAY_IMPORT_DIRECTORY_INDEX
      ? buffer.readUInt32LE(dataDirectories + DELAY_IMPORT_DIRECTORY_INDEX * 8)
      : 0
  if (importRva === 0 && delayImportRva === 0) {
    return []
  }
  const sections = []
  for (let index = 0; index < sectionCount; index += 1) {
    const header = optionalHeader + optionalHeaderSize + index * 40
    sections.push({
      virtualAddress: buffer.readUInt32LE(header + 12),
      size: Math.max(buffer.readUInt32LE(header + 8), buffer.readUInt32LE(header + 16)),
      rawOffset: buffer.readUInt32LE(header + 20)
    })
  }
  const fileOffset = (rva) => {
    const section = sections.find(
      (candidate) =>
        rva >= candidate.virtualAddress && rva < candidate.virtualAddress + candidate.size
    )
    if (!section) {
      throw new Error(`RVA 0x${rva.toString(16)} is outside every section`)
    }
    return rva - section.virtualAddress + section.rawOffset
  }
  const readCStringAtRva = (rva) => {
    const start = fileOffset(rva)
    const end = buffer.indexOf(0, start)
    if (end === -1) {
      throw new Error(`Unterminated DLL name at RVA 0x${rva.toString(16)}`)
    }
    return buffer.toString('latin1', start, end)
  }
  const names = []
  if (importRva !== 0) {
    for (
      let descriptor = fileOffset(importRva);
      descriptor + 20 <= buffer.length;
      descriptor += 20
    ) {
      const nameRva = buffer.readUInt32LE(descriptor + 12)
      if (nameRva === 0) {
        break
      }
      names.push(readCStringAtRva(nameRva))
    }
  }
  if (delayImportRva !== 0) {
    for (
      let descriptor = fileOffset(delayImportRva);
      descriptor + 32 <= buffer.length;
      descriptor += 32
    ) {
      const attrs = buffer.readUInt32LE(descriptor)
      const rawName = buffer.readUInt32LE(descriptor + 4)
      if (rawName === 0) {
        break
      }
      // Bit 0 of ImgDelayDescr.grAttrs indicates RVA-based fields; legacy PE32 uses VAs.
      const nameRva = (attrs & 1) !== 0 || isPe32Plus ? rawName : rawName - imageBase32
      names.push(readCStringAtRva(nameRva))
    }
  }
  return names
}

// Visual C++ Redistributable and debug CRT DLLs do not ship with Windows.
const DYNAMIC_VC_RUNTIME_RE =
  /^(?:(?:vcruntime|vcamp|msvcp|msvcr|msvcm|concrt|vcomp|vccorlib|mfcm?)\d+[a-z0-9_]*|ucrtbased)\.dll$/i

export function findDynamicVcRuntimeImports(dllNames) {
  return dllNames.filter((name) => DYNAMIC_VC_RUNTIME_RE.test(name))
}
