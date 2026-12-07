import { describe, expect, it } from 'vitest'
import { resolveLinuxMuslTarget } from './rust-binary-build.mjs'
import { ensureRustupTarget } from './rustup-target.mjs'

function fakeSpawn(results) {
  const calls = []
  const spawn = (program, args, options) => {
    calls.push({ program, args, options })
    return results[args.slice(0, 2).join(' ')] ?? { status: 1, stdout: '' }
  }
  return { spawn, calls }
}

describe('ensureRustupTarget', () => {
  it('skips the install when the target std is already present', () => {
    const { spawn, calls } = fakeSpawn({
      'target list': { status: 0, stdout: 'aarch64-apple-darwin\nx86_64-apple-darwin\n' }
    })
    expect(ensureRustupTarget('x86_64-apple-darwin', { cwd: '/crate', spawn })).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].options.cwd).toBe('/crate')
  })

  it('adds a missing cross target, as an arm64 Mac runner needs for x64 packaging', () => {
    const { spawn, calls } = fakeSpawn({
      'target list': { status: 0, stdout: 'aarch64-apple-darwin\n' },
      'target add': { status: 0 }
    })
    expect(ensureRustupTarget('x86_64-apple-darwin', { cwd: '/crate', spawn })).toBe(true)
    expect(calls.map((call) => call.args)).toEqual([
      ['target', 'list', '--installed'],
      ['target', 'add', 'x86_64-apple-darwin']
    ])
    expect(calls[1].options.cwd).toBe('/crate')
  })

  it('reports false without throwing when rustup is unavailable or the add fails', () => {
    const missing = fakeSpawn({})
    expect(ensureRustupTarget('x86_64-apple-darwin', { spawn: missing.spawn })).toBe(false)
    expect(missing.calls).toHaveLength(1)

    const failedAdd = fakeSpawn({
      'target list': { status: 0, stdout: 'aarch64-apple-darwin\n' },
      'target add': { status: 1 }
    })
    expect(ensureRustupTarget('x86_64-apple-darwin', { spawn: failedAdd.spawn })).toBe(false)
  })
})

describe('resolveLinuxMuslTarget', () => {
  it('never runs rustup target add when allowInstall is false', () => {
    const missing = fakeSpawn({
      'target list': { status: 0, stdout: 'x86_64-unknown-linux-gnu\n' },
      'target add': { status: 0 }
    })
    expect(resolveLinuxMuslTarget('x64', { allowInstall: false, spawn: missing.spawn })).toBeNull()
    expect(missing.calls.map((call) => call.args)).toEqual([['target', 'list', '--installed']])

    const installed = fakeSpawn({
      'target list': {
        status: 0,
        stdout: 'x86_64-unknown-linux-gnu\nx86_64-unknown-linux-musl\n'
      }
    })
    expect(resolveLinuxMuslTarget('x64', { allowInstall: false, spawn: installed.spawn })).toBe(
      'x86_64-unknown-linux-musl'
    )
    expect(installed.calls).toHaveLength(1)
  })
})
