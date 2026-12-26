import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ORCAD_TEMPLATE_TARGETS_DIR } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { agentBrowserDependencyBinaryPath } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-agent-browser-name.ts'
import { stageServerAgentBrowser } from './stage-server-agent-browser.mjs'

const dirs = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'orcad-server-browser-'))
  dirs.push(dir)
  return dir
}

function writeFile(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
  return path
}

function elf(arch) {
  const header = Buffer.alloc(64)
  header.set([0x7f, 0x45, 0x4c, 0x46], 0)
  header[4] = 2
  header[5] = 1
  header.writeUInt16LE(3, 16)
  header.writeBigUInt64LE(0x1000n, 24)
  header.writeUInt16LE(arch === 'arm64' ? 183 : 62, 18)
  return header
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex')
}

function dependencyDriver(repositoryRoot, target) {
  const [platform, arch, libc] = target.split('-')
  return writeFile(
    join(
      repositoryRoot,
      ...agentBrowserDependencyBinaryPath(platform, arch, libc === 'musl' ? 'musl' : 'glibc')
    ),
    elf(arch)
  )
}

function templateDriver(templateDir, target, arch, data) {
  return writeFile(
    join(templateDir, ORCAD_TEMPLATE_TARGETS_DIR, target, `agent-browser-linux-${arch}`),
    data
  )
}

describe('stageServerAgentBrowser', () => {
  it('stages the checkout dependency driver when the stock server template omits it', () => {
    const root = tempDir()
    const slotDir = join(root, 'slot')
    dependencyDriver(join(root, 'repo'), 'linux-arm64-glibc')

    const name = stageServerAgentBrowser({
      templateDir: join(root, 'template'),
      target: 'linux-arm64-glibc',
      targetManifest: {},
      slotDir,
      dependencyRoot: join(root, 'repo')
    })

    expect(name).toBe('agent-browser-linux-arm64')
    const destination = join(slotDir, name)
    expect(readFileSync(destination)).toEqual(elf('arm64'))
    expect(statSync(destination).mode & 0o111).not.toBe(0)
  })

  it('uses the template driver when the manifest provides one', () => {
    const root = tempDir()
    const slotDir = join(root, 'slot')
    const data = elf('x64')
    templateDriver(join(root, 'template'), 'linux-x64-glibc', 'x64', data)

    const name = stageServerAgentBrowser({
      templateDir: join(root, 'template'),
      target: 'linux-x64-glibc',
      targetManifest: {
        browserName: 'agent-browser-linux-x64',
        browserSha256: sha256(data)
      },
      slotDir,
      dependencyRoot: join(root, 'repo')
    })

    expect(name).toBe('agent-browser-linux-x64')
    expect(readFileSync(join(slotDir, name))).toEqual(data)
  })

  it('rejects a template driver whose bytes differ from the manifest', () => {
    const root = tempDir()
    templateDriver(join(root, 'template'), 'linux-x64-glibc', 'x64', elf('x64'))

    expect(() =>
      stageServerAgentBrowser({
        templateDir: join(root, 'template'),
        target: 'linux-x64-glibc',
        targetManifest: {
          browserName: 'agent-browser-linux-x64',
          browserSha256: sha256(Buffer.from('other'))
        },
        slotDir: join(root, 'slot'),
        dependencyRoot: join(root, 'repo')
      })
    ).toThrow(/hashed/)
  })

  it('falls back to the checkout dependency for a packagedBrowser reference', () => {
    const root = tempDir()
    const repo = join(root, 'repo')
    const dependency = dependencyDriver(repo, 'linux-x64-glibc')

    const name = stageServerAgentBrowser({
      templateDir: join(root, 'template'),
      target: 'linux-x64-glibc',
      targetManifest: {
        browserName: 'agent-browser-linux-x64',
        browserSha256: '0'.repeat(64),
        packagedBrowser: true
      },
      slotDir: join(root, 'slot'),
      dependencyRoot: repo
    })

    expect(name).toBe('agent-browser-linux-x64')
    expect(readFileSync(join(root, 'slot', name))).toEqual(readFileSync(dependency))
  })

  it('fails when neither the template nor the dependency has the driver', () => {
    const root = tempDir()

    expect(() =>
      stageServerAgentBrowser({
        templateDir: join(root, 'template'),
        target: 'linux-arm64-glibc',
        targetManifest: {},
        slotDir: join(root, 'slot'),
        dependencyRoot: join(root, 'repo')
      })
    ).toThrow(/agent-browser driver/)
  })
})
