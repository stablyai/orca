import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveDoubaoWorkerAdapterModule } from './doubao-worker-adapter-module'
import { TUI_AGENT_CONFIG } from '../../shared/agent-launch/catalog/tui-agent-config'

const ADAPTER = TUI_AGENT_CONFIG.doubao.workerAdapter?.adapterModule
if (!ADAPTER) {
  throw new Error('doubao workerAdapter must be configured for these tests')
}

let resourcesRestore: (() => void) | null = null

function withResourcesPath(value: string, run: () => void): void {
  const prior = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', {
    value,
    configurable: true,
    writable: true
  })
  resourcesRestore = () => {
    if (prior) {
      Object.defineProperty(process, 'resourcesPath', prior)
    } else {
      delete (process as { resourcesPath?: string }).resourcesPath
    }
    resourcesRestore = null
  }
  try {
    run()
  } finally {
    resourcesRestore()
  }
}

function setOverride(value: string): () => void {
  const previous = process.env.ORCA_WORKER_ADAPTER_PATH
  process.env.ORCA_WORKER_ADAPTER_PATH = value
  return () => {
    if (previous === undefined) {
      delete process.env.ORCA_WORKER_ADAPTER_PATH
    } else {
      process.env.ORCA_WORKER_ADAPTER_PATH = previous
    }
  }
}

afterEach(() => {
  delete process.env.ORCA_WORKER_ADAPTER_PATH
  resourcesRestore?.()
})

describe('resolveDoubaoWorkerAdapterModule (Node side)', () => {
  it('resolves the real adapter through the bundle-sibling walk in vitest layout', () => {
    delete process.env.ORCA_WORKER_ADAPTER_PATH
    const resolved = resolveDoubaoWorkerAdapterModule()
    expect(resolved).not.toBeNull()
    expect(resolved?.endsWith(ADAPTER)).toBe(true)
    expect(existsSync(resolved as string)).toBe(true)
  })

  it('honors an ORCA_WORKER_ADAPTER_PATH override that names an existing .mjs file', () => {
    const real = resolveDoubaoWorkerAdapterModule() as string
    const restore = setOverride(real)
    try {
      expect(resolveDoubaoWorkerAdapterModule()).toBe(real)
    } finally {
      restore()
    }
  })

  it('fails closed on a nonexistent override', () => {
    const restore = setOverride(join(tmpdir(), 'no', 'such', 'adapter.mjs'))
    try {
      expect(resolveDoubaoWorkerAdapterModule()).toBeNull()
    } finally {
      restore()
    }
  })

  it('fails closed on a relative override', () => {
    const restore = setOverride('relative-adapter.mjs')
    try {
      expect(resolveDoubaoWorkerAdapterModule()).toBeNull()
    } finally {
      restore()
    }
  })

  it('fails closed on a non-.mjs override', () => {
    const real = resolveDoubaoWorkerAdapterModule() as string
    const restore = setOverride(real.replace(/\.mjs$/, '.txt'))
    try {
      expect(resolveDoubaoWorkerAdapterModule()).toBeNull()
    } finally {
      restore()
    }
  })

  it('fails closed when the override is a directory', () => {
    const restore = setOverride(tmpdir())
    try {
      expect(resolveDoubaoWorkerAdapterModule()).toBeNull()
    } finally {
      restore()
    }
  })

  it('finds the packaged artifact at resourcesPath/app.asar.unpacked/out/shared/... before the sibling walk', () => {
    const staged = mkdtempSync(join(tmpdir(), 'doubao-packaged-'))
    const packaged = join(
      staged,
      'app.asar.unpacked',
      'out',
      'shared',
      'agent-launch',
      'startup'
    )
    mkdirSync(packaged, { recursive: true })
    copyFileSync(
      join(process.cwd(), 'src', 'shared', 'agent-launch', 'startup', ADAPTER),
      join(packaged, ADAPTER)
    )
    try {
      withResourcesPath(staged, () => {
        delete process.env.ORCA_WORKER_ADAPTER_PATH
        expect(resolveDoubaoWorkerAdapterModule()).toBe(join(packaged, ADAPTER))
      })
    } finally {
      rmSync(staged, { recursive: true, force: true })
    }
  })

  it('falls back to the sibling walk when the packaged candidate does not exist there', () => {
    const staged = mkdtempSync(join(tmpdir(), 'doubao-packaged-empty-'))
    const real = resolveDoubaoWorkerAdapterModule()
    try {
      withResourcesPath(staged, () => {
        delete process.env.ORCA_WORKER_ADAPTER_PATH
        expect(resolveDoubaoWorkerAdapterModule()).toBe(real)
      })
    } finally {
      rmSync(staged, { recursive: true, force: true })
    }
  })
})

describe('renderer import-graph boundary', () => {
  it('the shared adapter launch composer stays pure (no node imports)', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'shared', 'agent-launch', 'startup', 'doubao-worker-adapter-launch.ts'),
      'utf8'
    )
    expect(source).not.toMatch(/node:(fs|path|url)/)
    expect(source).not.toMatch(/process\.env/)
  })

  it('the shared startup builder imports only the pure composer for adapter resolution', () => {
    const source = readFileSync(
      join(process.cwd(), 'src', 'shared', 'agent-launch', 'startup', 'tui-agent-startup.ts'),
      'utf8'
    )
    expect(source).not.toMatch(/doubao-worker-adapter-module/)
    expect(source).not.toMatch(/from 'node:(fs|path|url)'/)
  })
})
