import { describe, expect, it } from 'vitest'
import { gatewayCaSignCommand } from './gateway-client-issuer'

describe('gatewayCaSignCommand', () => {
  it('runs the helper through sudo -n by default', () => {
    expect(
      gatewayCaSignCommand(
        'env-1',
        3,
        { ORCA_CREDENTIAL_GATEWAY_CA_SIGN: '/opt/sign' },
        undefined,
        'linux'
      )
    ).toEqual({
      program: 'sudo',
      args: ['-n', '/opt/sign', 'env-1', '3']
    })
  })

  it('runs the helper directly on Windows, which has no sudo', () => {
    expect(
      gatewayCaSignCommand(
        'env-1',
        3,
        { ORCA_CREDENTIAL_GATEWAY_CA_SIGN: 'C:\\orca\\sign.exe' },
        undefined,
        'win32'
      )
    ).toEqual({ program: 'C:\\orca\\sign.exe', args: ['env-1', '3'] })
  })

  it('runs the helper itself, without sudo, when ORCA_CREDENTIAL_GATEWAY_CA_SIGN_SUDO=0', () => {
    expect(
      gatewayCaSignCommand('env-1', 3, {
        ORCA_CREDENTIAL_GATEWAY_CA_SIGN: '/opt/sign',
        ORCA_CREDENTIAL_GATEWAY_CA_SIGN_SUDO: '0'
      })
    ).toEqual({ program: '/opt/sign', args: ['env-1', '3'] })
  })

  it('still reads the signer settings under their names before the rename', () => {
    expect(
      gatewayCaSignCommand('env-1', 3, {
        ORCA_RELAY_CA_SIGN: '/opt/old-sign',
        ORCA_RELAY_CA_SIGN_SUDO: '0'
      })
    ).toEqual({ program: '/opt/old-sign', args: ['env-1', '3'] })
  })
})
