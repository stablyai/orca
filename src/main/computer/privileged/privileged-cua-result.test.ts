import { describe, expect, it } from 'vitest'
import type { runProcess } from '@orca/process-host'
import { runProcess as execute } from '@orca/process-host'
import {
  privilegedCuaExecutable,
  privilegedCuaLaunchFailure,
  privilegedCuaResult
} from './privileged-cua-result'

type NativeResult = Awaited<ReturnType<typeof runProcess>>
const result = (change: Partial<NativeResult>): NativeResult => ({
  code: null,
  signal: null,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...change
})

describe('native privileged launch result boundary', () => {
  it('classifies an actual failed spawn and keeps unclassified process loss unknown', async () => {
    const error = await execute({
      program: '/nonexistent/orca-cua-launch-test',
      timeoutMs: 1000
    }).catch((error: unknown) => error)
    expect(privilegedCuaLaunchFailure(error).code).toBe('operator_presence_unavailable')
    expect(privilegedCuaLaunchFailure(new Error('lost after launch')).code).toBe('outcome_unknown')
  })
  it.each([{ signal: 'SIGKILL' as const }, { code: 13 }, { timedOut: true }])(
    'classifies pre-dispatch loss as unavailable: %j',
    (change) => {
      expect(() => privilegedCuaResult(result(change))).toThrow(
        expect.objectContaining({ code: 'operator_presence_unavailable' })
      )
    }
  )
  it.each([{ signal: 'SIGKILL' as const }, { code: 13 }, { timedOut: true }])(
    'classifies post-dispatch loss as unknown: %j',
    (change) => {
      expect(() =>
        privilegedCuaResult(result({ ...change, stdout: '{"phase":"dispatching"}\n' }))
      ).toThrow(expect.objectContaining({ code: 'outcome_unknown' }))
    }
  )
  it('accepts only a dispatch marker followed by the exact successful terminal result', () => {
    expect(
      privilegedCuaResult(
        result({
          code: 0,
          stdout: '{"phase":"dispatching"}\n{"ok":true,"code":"operator_action_required"}\n'
        })
      )
    ).toEqual({ code: 'operator_action_required' })
    expect(() =>
      privilegedCuaResult(
        result({ code: 0, stdout: '{"ok":true,"code":"operator_action_required"}' })
      )
    ).toThrow(expect.objectContaining({ code: 'outcome_unknown' }))
  })
  it.each(['expired', 'enrollment_recovery_required'])(
    'preserves safe native denial %s without exposing output',
    (code) => {
      expect(() =>
        privilegedCuaResult(
          result({ code: 13, stdout: `{"ok":false,"code":"${code}"}`, stderr: 'sensitive' })
        )
      ).toThrow(expect.objectContaining({ code }))
    }
  )
  it('uses the checkout instead of Electron development resources', () => {
    expect(
      privilegedCuaExecutable({
        isPackaged: false,
        resourcesPath: '/Electron.app/Contents/Resources',
        moduleDir: '/checkout/out/main'
      })
    ).toBe(
      '/checkout/native/computer-use-macos/.build/release/Orca Privileged CUA.app/Contents/MacOS/orca-privileged-cua'
    )
  })
  it('resolves only the packaged app resources in release', () => {
    expect(
      privilegedCuaExecutable({
        isPackaged: true,
        resourcesPath: '/Orca.app/Contents/Resources',
        moduleDir: '/Orca.app/Contents/Resources/app.asar/out/main'
      })
    ).toBe(
      '/Orca.app/Contents/Resources/Orca Privileged CUA.app/Contents/MacOS/orca-privileged-cua'
    )
  })
  it('has no approval app in a headless orcad artifact', () => {
    expect(
      privilegedCuaExecutable({
        isPackaged: false,
        resourcesPath: undefined,
        moduleDir: '/.orca-server/orcad-artifacts/darwin-arm64/version'
      })
    ).toBeNull()
  })
  it('keeps packaged resources available to app-less Electron workers', () => {
    expect(
      privilegedCuaExecutable({
        isPackaged: false,
        resourcesPath: '/Orca.app/Contents/Resources',
        moduleDir: '/Orca.app/Contents/Resources/app.asar/out/main'
      })
    ).toBe(
      '/Orca.app/Contents/Resources/Orca Privileged CUA.app/Contents/MacOS/orca-privileged-cua'
    )
  })
})
