import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { i18n } from '../i18n/i18n'
import {
  sshTargetRemovalReply,
  SshTargetRemovalError,
  unwrapSshTargetRemovalReply
} from '../../../shared/remote-runtime/ssh/ssh-target-removal-refusal'
import { RuntimeRpcCallError } from '../runtime/rpc/calls/runtime-rpc-result'
import { summarizeSshBulkRemove } from '../components/settings/ssh/targets/ssh-bulk-remove-summary'
import { sshTargetRemovalErrorMessage } from './ssh-target-removal-error'

const localized = 'Stoppe zuerst den Server, oder vergiss ihn, wenn der Host nicht mehr existiert.'
const language = i18n.language
const testLanguage = 'en-x-ssh-removal-test'

beforeAll(async () => {
  i18n.addResourceBundle(testLanguage, 'translation', {
    settings: { ssh: { errors: { removeManagedActive: localized } } }
  })
  await i18n.changeLanguage(testLanguage)
})

afterAll(async () => {
  await i18n.changeLanguage(language)
  i18n.removeResourceBundle(testLanguage, 'translation')
})

function bulkDescription(error: unknown): string | undefined {
  return summarizeSshBulkRemove({
    removedCount: 0,
    skipped: [],
    failed: [{ label: 'box', error }]
  }).description
}

describe('SSH removal refusal display', () => {
  async function ipcRefusal(): Promise<unknown> {
    const reply = structuredClone(
      await sshTargetRemovalReply(async () => {
        throw new SshTargetRemovalError()
      })
    )
    try {
      unwrapSshTargetRemovalReply(reply)
    } catch (error) {
      return error
    }
    return undefined
  }

  it('localizes a single IPC refusal after its structured clone', async () => {
    expect(sshTargetRemovalErrorMessage(await ipcRefusal(), 'Failed to remove target')).toBe(
      localized
    )
  })

  it('localizes a bulk IPC refusal after its structured clone', async () => {
    expect(bulkDescription(await ipcRefusal())).toBe(`box: ${localized}`)
  })

  it('localizes paired RPC refusals for single and bulk removal', () => {
    const error = new RuntimeRpcCallError({
      id: 'remove',
      ok: false,
      error: {
        code: 'ssh-remove-managed-active',
        message: 'The server refused removal.',
        data: { code: 'ssh-remove-managed-active', requiredActions: ['stop', 'forget'] }
      },
      _meta: { runtimeId: 'runtime' }
    })

    expect(sshTargetRemovalErrorMessage(error, 'Failed to remove target')).toBe(localized)
    expect(bulkDescription(error)).toBe(`box: ${localized}`)
  })

  it('keeps unknown errors and the existing non-error fallback in both paths', () => {
    const error = new Error("Error invoking remote method 'ssh:removeTarget': Error: disk full")
    expect(sshTargetRemovalErrorMessage(error, 'fallback')).toBe('disk full')
    expect(bulkDescription(error)).toBe('box: disk full')
    expect(sshTargetRemovalErrorMessage(null, 'fallback')).toBe('fallback')
    expect(bulkDescription(null)).toBe('box: Failed to remove target')
    expect(sshTargetRemovalErrorMessage(new Error('line one\nline two'), 'fallback')).toBe(
      'line one\nline two'
    )
  })
})
