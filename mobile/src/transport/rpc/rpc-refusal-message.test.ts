import { describe, expect, it } from 'vitest'
import { HostCopyError } from '../../../../src/shared/host-copy/host-copy-error'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostRpcErrorText, interpretOrThrowRefusalMessage } from './rpc-refusal-message'
import { RpcRefusedError } from './rpc-refused-error'

const zhHant: Record<string, string> = {
  'hostCopy.antigravitySigningInSelectLater': 'Antigravity 正在登入。請在登入完成後再選擇帳戶。'
}
const t: Translate = (key, fallback) => zhHant[key] ?? fallback
const coded = new HostCopyError('antigravitySigningInSelectLater')

function thrownBy(interpret: () => unknown): unknown {
  try {
    interpretOrThrowRefusalMessage(interpret, 'Could not switch account')
  } catch (error) {
    return error
  }
  throw new Error('expected a throw')
}

describe('interpretOrThrowRefusalMessage', () => {
  it('rethrows a host refusal with its code and data, so a reader can word it', () => {
    const error = thrownBy(() => {
      throw new RpcRefusedError('runtime_error', coded.message, coded.data)
    })
    expect(error).toBeInstanceOf(RpcRefusedError)
    expect(error).toMatchObject({ code: 'runtime_error', message: coded.message, data: coded.data })
    expect(String(error)).toBe(`Error: ${coded.message}`)
  })

  it('falls back on an empty refusal and keeps other errors plain', () => {
    const empty = thrownBy(() => {
      throw new RpcRefusedError('runtime_error', '', { hostCopy: { code: 'x' } })
    })
    expect(empty).toMatchObject({
      message: 'Could not switch account',
      data: { hostCopy: { code: 'x' } }
    })
    const other = thrownBy(() => {
      throw new TypeError('bad reply')
    })
    expect(other).not.toBeInstanceOf(RpcRefusedError)
    expect(other).toMatchObject({ message: 'bad reply' })
  })
})

describe('hostRpcErrorText', () => {
  it('translates a coded refusal, thrown or as a refused reply', () => {
    const zh = 'Antigravity 正在登入。請在登入完成後再選擇帳戶。'
    expect(
      hostRpcErrorText(new RpcRefusedError('runtime_error', coded.message, coded.data), t)
    ).toBe(zh)
    expect(hostRpcErrorText({ message: coded.message, data: coded.data }, t)).toBe(zh)
  })

  it("keeps the host's English from an older host or for an unknown code", () => {
    expect(hostRpcErrorText(new RpcRefusedError('runtime_error', coded.message), t)).toBe(
      coded.message
    )
    expect(
      hostRpcErrorText({ message: 'Newer words', data: { hostCopy: { code: 'newer' } } }, t)
    ).toBe('Newer words')
    expect(hostRpcErrorText(new Error('offline'), t)).toBe('offline')
    expect(hostRpcErrorText('lost', t)).toBe('lost')
  })
})
