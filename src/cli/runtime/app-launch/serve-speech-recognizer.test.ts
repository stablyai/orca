import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { findAppSpeechRecognizerDir } from './serve-speech-recognizer'

it('uses an absolute, matching Linux engine path only as a fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-serve-speech-'))
  try {
    const appRoot = join(root, 'orca-server')
    const configuredDir = join(root, 'speech', 'node_modules')
    const bundledDir = join(appRoot, 'node_modules')
    for (const dir of [configuredDir, bundledDir]) {
      const facade = join(dir, 'transcribe-cpp')
      const native = join(dir, '@transcribe-cpp', 'linux-x64-cpu-vulkan')
      mkdirSync(facade, { recursive: true })
      mkdirSync(native, { recursive: true })
      writeFileSync(join(facade, 'package.json'), '{}')
      writeFileSync(join(native, 'contract.json'), '{}')
      expect(findAppSpeechRecognizerDir(appRoot, 'linux', 'x64', configuredDir)).toBe(dir)
    }
    rmSync(bundledDir, { recursive: true })

    expect(findAppSpeechRecognizerDir(appRoot, 'linux', 'arm64', configuredDir)).toBeUndefined()
    expect(findAppSpeechRecognizerDir(appRoot, 'win32', 'x64', configuredDir)).toBeUndefined()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
