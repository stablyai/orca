// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Project } from '../../../../../../shared/project/project-types'
import { useProjectSecretsState } from './use-project-secrets-state'

const originalApi = window.api

const project: Project = {
  id: 'project-secrets',
  displayName: 'Secrets',
  badgeColor: '#000',
  kind: 'folder',
  sourceRepoIds: [],
  createdAt: 0,
  updatedAt: 0
}

function stubListSecretBindings(error: Error): void {
  Object.defineProperty(window, 'api', {
    value: {
      ...originalApi,
      projects: {
        ...originalApi?.projects,
        listSecretBindings: vi.fn().mockRejectedValue(error)
      }
    },
    configurable: true,
    writable: true
  })
}

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', {
    value: originalApi,
    configurable: true,
    writable: true
  })
})

it('shows the bare reason when listing bindings fails across IPC', async () => {
  stubListSecretBindings(
    new Error(
      "Error invoking remote method 'projects:listSecretBindings': Error: Secret store is locked"
    )
  )
  const { result } = renderHook(() => useProjectSecretsState(project, null))
  await waitFor(() => expect(result.current.checkError).toBe('Secret store is locked'))
  expect(result.current.hostUnsupported).toBe(false)
})
