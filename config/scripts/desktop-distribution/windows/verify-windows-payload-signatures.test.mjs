import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  POWERSHELL_TIMEOUT_MS,
  findSignatureOffenders,
  verifyWindowsPayloadSignatures
} from './verify-windows-payload-signatures.mjs'

const SIGNPATH = 'CN=SignPath Foundation, O=SignPath Foundation, L=Lewes, S=Delaware, C=US'
const MICROSOFT = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US'

function makePayload(files) {
  const root = mkdtempSync(join(tmpdir(), 'orca-payload-'))
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), '')
  }
  return root
}

// Answers like the PowerShell script, reading the file list it was handed.
function fakePowerShell(signerFor) {
  return vi.fn((_command, _args, options) => {
    const paths = readFileSync(options.env.ORCA_WINDOWS_SIGNATURE_LIST, 'utf8').split('\n')
    const rows = paths.map((path) => {
      const subject = signerFor(path)
      return { path, status: subject ? 'Valid' : 'NotSigned', signerSubject: subject }
    })
    return { status: 0, stdout: JSON.stringify(rows), stderr: '' }
  })
}

describe('findSignatureOffenders', () => {
  it('accepts the expected signer and Microsoft vendor signatures only when valid', () => {
    const offenders = findSignatureOffenders(
      [
        { path: 'Orca.exe', status: 'Valid', signerSubject: SIGNPATH },
        { path: 'conpty.dll', status: 'Valid', signerSubject: MICROSOFT },
        { path: 'conpty.node', status: 'NotSigned', signerSubject: null },
        { path: 'tampered.dll', status: 'HashMismatch', signerSubject: SIGNPATH },
        { path: 'other.dll', status: 'Valid', signerSubject: 'CN=Someone Else' }
      ],
      { expectedSigners: [SIGNPATH] }
    )
    expect(offenders.map((offender) => offender.path)).toEqual([
      'conpty.node',
      'tampered.dll',
      'other.dll'
    ])
  })

  const verdicts = (subjects) =>
    findSignatureOffenders(
      subjects.map((signerSubject, index) => ({
        path: `f${index}`,
        status: 'Valid',
        signerSubject
      })),
      { expectedSigners: [SIGNPATH] }
    ).map((offender) => offender.path)

  it('matches our signer on CN alone, so renewed address fields still pass', () => {
    expect(
      verdicts([
        'CN = SignPath Foundation,O=SignPath Foundation, L=Lewes, S=Delaware, C=US',
        'CN=SignPath Foundation, O=SignPath Foundation, L=Wilmington, S=Delaware, C=US'
      ])
    ).toEqual([])
  })

  it('rejects look-alike subjects that a substring match would accept', () => {
    expect(
      verdicts([
        'CN=SignPath Foundation Imitation, O=Someone',
        'CN="Evil, CN=SignPath Foundation", O=Someone',
        'CN=Evil, CN=SignPath Foundation, O=Someone',
        'O=SignPath Foundation, CN=Not SignPath'
      ])
    ).toEqual(['f0', 'f1', 'f2', 'f3'])
  })

  it('matches Microsoft vendors on CN and O', () => {
    expect(
      verdicts([
        'CN=Microsoft Windows, O=Microsoft Corporation, L=Somewhere, C=US',
        'CN=Microsoft Windows, O=Not Microsoft'
      ])
    ).toEqual(['f1'])
  })
})

describe('verifyWindowsPayloadSignatures', () => {
  it('checks every binary in one PowerShell call and reports the unsigned ones', () => {
    const root = makePayload([
      'Orca.exe',
      'resources/node_modules/node-pty/build/Release/conpty.node',
      'resources/node_modules/node-pty/build/Release/conpty/conpty.dll'
    ])
    const signers = {
      'Orca.exe': SIGNPATH,
      'resources/node_modules/node-pty/build/Release/conpty/conpty.dll': MICROSOFT
    }
    const spawn = fakePowerShell((path) => signers[path] ?? null)
    const { signatures, offenders } = verifyWindowsPayloadSignatures({
      root,
      platform: 'win32',
      spawnSyncImpl: spawn,
      expectedSigners: [SIGNPATH]
    })
    expect(spawn).toHaveBeenCalledTimes(1)
    const [, args, options] = spawn.mock.calls[0]
    expect(args).not.toContain('Bypass')
    expect(args.join(' ')).toContain('[Console]::OutputEncoding = [Text.Encoding]::UTF8')
    expect(options.timeout).toBe(POWERSHELL_TIMEOUT_MS)
    expect(signatures).toHaveLength(3)
    expect(offenders.map((offender) => offender.path)).toEqual([
      'resources/node_modules/node-pty/build/Release/conpty.node'
    ])
  })

  it('refuses to run off Windows and on an empty payload', () => {
    const root = makePayload(['resources/app.asar'])
    expect(() => verifyWindowsPayloadSignatures({ root, platform: 'linux' })).toThrow(
      'requires Windows'
    )
    expect(() =>
      verifyWindowsPayloadSignatures({ root, platform: 'win32', spawnSyncImpl: vi.fn() })
    ).toThrow('No Windows binaries')
  })

  it('fails when PowerShell returns a different number of rows', () => {
    const root = makePayload(['Orca.exe', 'a.dll'])
    const spawn = vi.fn(() => ({ status: 0, stdout: '[]', stderr: '' }))
    expect(() =>
      verifyWindowsPayloadSignatures({ root, platform: 'win32', spawnSyncImpl: spawn })
    ).toThrow('0 signatures for 2 files')
  })
})
