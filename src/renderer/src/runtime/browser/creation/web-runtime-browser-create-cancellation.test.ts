import { expect, it } from 'vitest'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import {
  cancelWebRuntimeBrowserCreatesForWorktree,
  deferWebRuntimeBrowserCloseForWorktreeShutdown,
  recordWebRuntimeBrowserCreateUserClose,
  trackWebRuntimeBrowserCreate
} from './web-runtime-browser-create-cancellation'

const provisional = { environmentId: 'env-1', worktreeId: 'wt-1', remotePageId: 'provisional' }
const adopted = { ...provisional, remotePageId: 'host-minted' }

it('matches a close before a host-minted id is known only to the create that returns that id', () => {
  const create = trackWebRuntimeBrowserCreate(provisional)
  const parallel = trackWebRuntimeBrowserCreate({ ...provisional, remotePageId: 'parallel' })
  const otherWorktree = trackWebRuntimeBrowserCreate({ ...provisional, worktreeId: 'wt-2' })
  const otherEnvironment = trackWebRuntimeBrowserCreate({ ...provisional, environmentId: 'env-2' })
  try {
    recordWebRuntimeBrowserCreateUserClose(adopted, true)
    expect(create.signal.aborted).toBe(false)
    create.identifyCreatedPage(adopted.remotePageId)
    parallel.identifyCreatedPage('other-page')
    otherWorktree.identifyCreatedPage(adopted.remotePageId)
    otherEnvironment.identifyCreatedPage(adopted.remotePageId)
    expect(create.signal.aborted).toBe(true)
    expect(create.closeHandled(adopted.remotePageId)).toBe(true)
    expect(parallel.signal.aborted).toBe(false)
    expect(otherWorktree.signal.aborted).toBe(false)
    expect(otherEnvironment.signal.aborted).toBe(false)
  } finally {
    create.dispose()
    parallel.dispose()
    otherWorktree.dispose()
    otherEnvironment.dispose()
  }
})

it('keeps a staged user close through the reply and drops it after settlement', () => {
  const create = trackWebRuntimeBrowserCreate(provisional)
  try {
    recordWebRuntimeBrowserCreateUserClose(provisional, false)
    create.identifyCreatedPage(adopted.remotePageId)
    expect(create.signal.aborted).toBe(true)
    expect(create.closeHandled(adopted.remotePageId)).toBe(false)
  } finally {
    create.dispose()
  }
  const next = trackWebRuntimeBrowserCreate(provisional)
  try {
    next.identifyCreatedPage(adopted.remotePageId)
    expect(next.signal.aborted).toBe(false)
  } finally {
    next.dispose()
  }
})

it('shutdown defers known pages and retains ownership of adopted pages it already closes', () => {
  const create = trackWebRuntimeBrowserCreate(provisional)
  const otherWorktree = trackWebRuntimeBrowserCreate({ ...provisional, worktreeId: 'wt-2' })
  try {
    cancelWebRuntimeBrowserCreatesForWorktree(provisional.worktreeId)
    const staged: RemoteBrowserPageHandle = { ...provisional, staged: true }
    expect(deferWebRuntimeBrowserCloseForWorktreeShutdown(provisional.worktreeId, staged)).toBe(
      true
    )
    expect(deferWebRuntimeBrowserCloseForWorktreeShutdown(adopted.worktreeId, adopted)).toBe(false)
    create.identifyCreatedPage(adopted.remotePageId)
    expect(create.signal.aborted).toBe(true)
    expect(create.closeHandled(adopted.remotePageId)).toBe(true)
    expect(create.deferredShutdownClose(adopted.remotePageId)).toBeUndefined()
    expect(otherWorktree.deferredShutdownClose(staged.remotePageId)).toBeUndefined()
    expect(otherWorktree.signal.aborted).toBe(false)
  } finally {
    create.dispose()
    otherWorktree.dispose()
  }
})

it('retains the transferred shutdown handle only for its worktree, environment and page', () => {
  const owner = trackWebRuntimeBrowserCreate(provisional)
  const otherEnvironment = trackWebRuntimeBrowserCreate({ ...provisional, environmentId: 'env-2' })
  const otherWorktree = trackWebRuntimeBrowserCreate({ ...provisional, worktreeId: 'wt-2' })
  const otherPage = trackWebRuntimeBrowserCreate({ ...provisional, remotePageId: 'other-page' })
  const handle = { environmentId: adopted.environmentId, remotePageId: adopted.remotePageId }
  try {
    owner.identifyCreatedPage(adopted.remotePageId)
    otherEnvironment.identifyCreatedPage(adopted.remotePageId)
    otherWorktree.identifyCreatedPage(adopted.remotePageId)
    expect(deferWebRuntimeBrowserCloseForWorktreeShutdown(adopted.worktreeId, handle)).toBe(true)
    expect(owner.deferredShutdownClose(adopted.remotePageId)).toBe(handle)
    expect(owner.deferredShutdownClose(provisional.remotePageId)).toBeUndefined()
    for (const unrelated of [otherEnvironment, otherWorktree, otherPage]) {
      expect(unrelated.deferredShutdownClose(adopted.remotePageId)).toBeUndefined()
    }
  } finally {
    for (const create of [owner, otherEnvironment, otherWorktree, otherPage]) {
      create.dispose()
    }
  }
})
