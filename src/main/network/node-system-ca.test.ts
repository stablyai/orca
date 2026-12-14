import { describe, expect, it, vi } from 'vitest'
import { enableNodeSystemCaCertificates } from './node-system-ca'

describe('enableNodeSystemCaCertificates', () => {
  it('merges default and system certificates without duplicates', () => {
    const installed: string[][] = []
    const result = enableNodeSystemCaCertificates({
      env: {},
      execArgv: [],
      tlsApi: {
        getCACertificates: (type) =>
          type === 'default' ? ['CERT-A', 'CERT-EXTRA'] : ['CERT-A', 'CERT-OS-1', 'CERT-OS-2'],
        setDefaultCACertificates: (certs) => {
          installed.push([...certs])
        }
      }
    })

    expect(result).toBe(true)
    expect(installed).toEqual([['CERT-A', 'CERT-EXTRA', 'CERT-OS-1', 'CERT-OS-2']])
  })

  it('skips when NODE_USE_SYSTEM_CA is 0 or 1', () => {
    const getCACertificates = vi.fn(() => ['CERT-A'])
    const setDefaultCACertificates = vi.fn()

    expect(
      enableNodeSystemCaCertificates({
        env: { NODE_USE_SYSTEM_CA: '0' },
        execArgv: [],
        tlsApi: { getCACertificates, setDefaultCACertificates }
      })
    ).toBe(false)

    expect(
      enableNodeSystemCaCertificates({
        env: { NODE_USE_SYSTEM_CA: '1' },
        execArgv: [],
        tlsApi: { getCACertificates, setDefaultCACertificates }
      })
    ).toBe(false)

    expect(getCACertificates).not.toHaveBeenCalled()
    expect(setDefaultCACertificates).not.toHaveBeenCalled()
  })

  it('skips when an explicit Node CA flag is set in execArgv or NODE_OPTIONS', () => {
    const getCACertificates = vi.fn(() => ['CERT-A'])
    const setDefaultCACertificates = vi.fn()
    const cases = [
      { env: {}, execArgv: ['--use-system-ca'] },
      { env: {}, execArgv: ['--no-use-system-ca'] },
      { env: {}, execArgv: ['--use-openssl-ca'] },
      { env: {}, execArgv: ['--use-bundled-ca'] },
      { env: {}, execArgv: ['--use-bundled-ca=true'] },
      { env: {}, execArgv: ['--use_openssl_ca'] },
      { env: { NODE_OPTIONS: '--max-old-space-size=4096 --use-system-ca' }, execArgv: [] },
      { env: { NODE_OPTIONS: '  --use-openssl-ca  --trace-warnings ' }, execArgv: [] },
      { env: { NODE_OPTIONS: '--no-use-system-ca' }, execArgv: [] },
      { env: { NODE_OPTIONS: '--use-bundled-ca=true' }, execArgv: [] },
      { env: { NODE_OPTIONS: '"--use-openssl-ca"' }, execArgv: [] },
      { env: { NODE_OPTIONS: '--use-"bundled"-ca' }, execArgv: [] },
      { env: { NODE_OPTIONS: '--title="a \\" b" --use-bundled-ca' }, execArgv: [] },
      { env: { NODE_OPTIONS: '--use_system_ca' }, execArgv: [] }
    ]

    for (const testCase of cases) {
      expect(
        enableNodeSystemCaCertificates({
          ...testCase,
          tlsApi: { getCACertificates, setDefaultCACertificates }
        })
      ).toBe(false)
    }

    expect(getCACertificates).not.toHaveBeenCalled()
    expect(setDefaultCACertificates).not.toHaveBeenCalled()
  })

  it('does not treat a CA flag name inside a quoted NODE_OPTIONS value as an explicit CA flag', () => {
    for (const nodeOptions of [
      '--title="x --use-bundled-ca y"',
      '--title="a \\" --use-bundled-ca"',
      '--title=x\t--use-bundled-ca'
    ]) {
      const installed: string[][] = []
      expect(
        enableNodeSystemCaCertificates({
          env: { NODE_OPTIONS: nodeOptions },
          execArgv: [],
          tlsApi: {
            getCACertificates: (type) => (type === 'default' ? ['CERT-A'] : ['CERT-OS']),
            setDefaultCACertificates: (certs) => {
              installed.push([...certs])
            }
          }
        })
      ).toBe(true)

      expect(installed).toEqual([['CERT-A', 'CERT-OS']])
    }
  })

  it('does nothing when runtime lacks Node 24 tls CA functions', () => {
    expect(
      enableNodeSystemCaCertificates({
        env: {},
        execArgv: [],
        tlsApi: {}
      })
    ).toBe(false)
  })

  it('does not overwrite defaults when default or system cert list is empty', () => {
    const setDefaultCACertificates = vi.fn()

    expect(
      enableNodeSystemCaCertificates({
        env: {},
        execArgv: [],
        tlsApi: {
          getCACertificates: (type) => (type === 'default' ? [] : ['CERT-OS']),
          setDefaultCACertificates
        }
      })
    ).toBe(false)

    expect(
      enableNodeSystemCaCertificates({
        env: {},
        execArgv: [],
        tlsApi: {
          getCACertificates: (type) => (type === 'default' ? ['CERT-A'] : []),
          setDefaultCACertificates
        }
      })
    ).toBe(false)

    expect(setDefaultCACertificates).not.toHaveBeenCalled()
  })

  it('warns and returns false if loading OS certificates throws', () => {
    const warn = vi.fn()
    const error = new Error('store unreadable')

    expect(
      enableNodeSystemCaCertificates({
        env: {},
        execArgv: [],
        warn,
        tlsApi: {
          getCACertificates: () => {
            throw error
          },
          setDefaultCACertificates: vi.fn()
        }
      })
    ).toBe(false)

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[1]).toBe(error)
  })
})
