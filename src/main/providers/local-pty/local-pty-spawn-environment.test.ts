import { afterEach, expect, it, vi } from 'vitest'
import { buildInheritedLocalPtyEnvironment } from './local-pty-spawn-environment'

afterEach(() => {
  vi.unstubAllEnvs()
})

it("does not inherit headless serve's virtual display into local PTY shells (#70197)", () => {
  vi.stubEnv('DISPLAY', ':99')
  vi.stubEnv('ORCA_VIRTUAL_DISPLAY', ':99')

  const env = buildInheritedLocalPtyEnvironment(undefined)

  expect(env.DISPLAY).toBeUndefined()
  expect(env.ORCA_VIRTUAL_DISPLAY).toBeUndefined()
})

it('keeps a real desktop DISPLAY when serve adopted a different virtual display', () => {
  vi.stubEnv('DISPLAY', ':0')
  vi.stubEnv('ORCA_VIRTUAL_DISPLAY', ':99')

  const env = buildInheritedLocalPtyEnvironment(undefined)

  expect(env.DISPLAY).toBe(':0')
  expect(env.ORCA_VIRTUAL_DISPLAY).toBeUndefined()
})

it('keeps a DISPLAY the spawn request asked for explicitly', () => {
  vi.stubEnv('DISPLAY', ':99')
  vi.stubEnv('ORCA_VIRTUAL_DISPLAY', ':99')

  const env = buildInheritedLocalPtyEnvironment({ DISPLAY: ':99' })

  expect(env.DISPLAY).toBe(':99')
  expect(env.ORCA_VIRTUAL_DISPLAY).toBeUndefined()
})

it('drops an inherited DISPLAY when the request replaces only the marker', () => {
  vi.stubEnv('DISPLAY', ':99')
  vi.stubEnv('ORCA_VIRTUAL_DISPLAY', ':99')

  const env = buildInheritedLocalPtyEnvironment({ ORCA_VIRTUAL_DISPLAY: ':other' })

  expect(env.DISPLAY).toBeUndefined()
  expect(env.ORCA_VIRTUAL_DISPLAY).toBeUndefined()
})

it("does not treat the request's marker as inherited when serve adopted none", () => {
  vi.stubEnv('DISPLAY', ':0')
  vi.stubEnv('ORCA_VIRTUAL_DISPLAY', 'placeholder')
  delete process.env.ORCA_VIRTUAL_DISPLAY

  const env = buildInheritedLocalPtyEnvironment({ ORCA_VIRTUAL_DISPLAY: ':0' })

  expect(env.DISPLAY).toBe(':0')
  expect(env.ORCA_VIRTUAL_DISPLAY).toBeUndefined()
})
