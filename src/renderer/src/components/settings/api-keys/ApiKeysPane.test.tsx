// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiKeyEditResult, ApiKeyEntry } from '../../../../../shared/api-keys/api-keys-types'
import { ApiKeysPane } from './ApiKeysPane'

vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => false
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// A save the user walked away from may finish after they opened the form again: it must not close
// that newer form and drop what they typed there.
it('keeps a newer form open when a save from a closed one finishes', async () => {
  let finishAdd: (result: ApiKeyEditResult) => void = () => {}
  vi.stubGlobal('api', {
    apiKeys: {
      list: async () => ({ ok: true, value: [] }),
      add: () => new Promise<ApiKeyEditResult>((resolve) => (finishAdd = resolve))
    }
  })
  render(<ApiKeysPane />)
  const type = (id: string, value: string): void => {
    const field = document.getElementById(id)
    if (!field) {
      throw new Error(`no field #${id}`)
    }
    fireEvent.change(field, { target: { value } })
  }

  fireEvent.click(await screen.findByRole('button', { name: 'Add key' }))
  type('api-key-name', 'FIRST_KEY')
  type('api-key-service', 'First')
  type('api-key-value', 'made-up-value-first-0001')
  type('api-key-hosts', 'api.first.test')
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.getElementById('api-key-name')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Add key' }))
  type('api-key-name', 'SECOND_DRAFT')
  const saved: ApiKeyEntry = {
    id: 'k1',
    name: 'FIRST_KEY',
    service: 'First',
    allowedHosts: ['api.first.test'],
    attach: { kind: 'header', header: 'Authorization' },
    envAllowed: false,
    allowedMethods: ['GET'],
    dailyLimit: null,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    usage: null
  }
  await act(async () => finishAdd({ ok: true, entry: saved }))

  const name = document.getElementById('api-key-name')
  expect(name instanceof HTMLInputElement && name.value).toBe('SECOND_DRAFT')
})
