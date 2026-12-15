import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'
import { EMPTY_FORM } from '../../../ssh-host-form/ssh-target-draft'
import { saveNewSshHostFromForm } from './add-remote-host-ssh-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

describe('saveNewSshHostFromForm', () => {
  it('reports the ssh:addTarget failure without the Electron invoke wrapper', async () => {
    const result = await saveNewSshHostFromForm({
      form: { ...EMPTY_FORM, host: 'example.test' },
      ssh: {
        listTargets: vi.fn(async () => []),
        // Main's handler throws this when SSH target storage is not initialized yet.
        addTarget: vi.fn(async () => {
          throw new Error(
            "Error invoking remote method 'ssh:addTarget': TypeError: Cannot read properties of null (reading 'addTarget')"
          )
        })
      },
      recordSshRepoReadoptions: vi.fn(),
      setSshTargetsMetadata: vi.fn(),
      recordFeatureInteraction: vi.fn()
    })

    expect(result).toBe('failed')
    expect(toast.error).toHaveBeenCalledWith(
      "TypeError: Cannot read properties of null (reading 'addTarget')"
    )
  })
})
