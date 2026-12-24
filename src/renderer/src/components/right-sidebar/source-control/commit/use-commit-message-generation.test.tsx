// @vitest-environment happy-dom
import { act } from 'react'
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { ResolvedSourceControlAiGenerationParams } from '../../../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { createRunningCommitMessageGenerationRecord } from '@/store/slices/hosted-review/generation/commit-message-generation'
import {
  getWorktreeOperationStore,
  writeWorktreeCommitDraft
} from '../panel/worktree-operation-store'
import { useSourceControlCommitMessageGeneration } from './use-commit-message-generation'

const mocks = vi.hoisted(() => ({
  generate: vi.fn(),
  cancel: vi.fn()
}))

vi.mock('@/runtime/source-control/git/runtime-git-generation-client', () => ({
  generateRuntimeCommitMessage: mocks.generate,
  cancelRuntimeGenerateCommitMessage: mocks.cancel
}))

const GENERATED = 'Fix login redirect'
const AI_PARAMS: ResolvedSourceControlAiGenerationParams = { agentId: 'claude', model: 'sonnet' }
let worktreeId = ''
let worktreeSeq = 0

function renderGeneration() {
  const operationStore = getWorktreeOperationStore(worktreeId, null, undefined)
  const state = useAppStore.getState()
  return {
    operationStore,
    ...renderHook(() =>
      useSourceControlCommitMessageGeneration({
        activeRepo: null,
        activeRepoTarget: { kind: 'local' },
        activeWorktreeId: worktreeId,
        allocateCommitMessageGenerationRequestId: state.allocateCommitMessageGenerationRequestId,
        openCommitGenerationDialog: vi.fn(),
        operationStore,
        setCommitMessageGenerationRecord: state.setCommitMessageGenerationRecord,
        updateCommitDraft: (update) => writeWorktreeCommitDraft(operationStore, update),
        updateCommitMessageGenerationRecord: state.updateCommitMessageGenerationRecord,
        worktreePath: `/repo/${worktreeId}`
      })
    )
  }
}

beforeEach(() => {
  worktreeId = `repo::/wt-${++worktreeSeq}`
  mocks.generate.mockReset()
  mocks.cancel.mockReset()
})

afterEach(cleanup)

describe('useSourceControlCommitMessageGeneration', () => {
  it.each([
    { name: 'an empty draft', draft: '', expected: GENERATED },
    { name: 'a newline-only draft', draft: '\n', expected: GENERATED },
    {
      name: 'a draft of spaces and a newline',
      draft: '\n  ',
      expected: GENERATED
    },
    { name: 'typed text', draft: 'my own subject', expected: 'my own subject' },
    {
      name: 'typed text with surrounding whitespace',
      draft: '\n my edit ',
      expected: '\n my edit '
    }
  ])('writes the generated message over $name only when it holds no text', async (row) => {
    mocks.generate.mockResolvedValue({ success: true, message: GENERATED })
    const { operationStore, result } = renderGeneration()
    writeWorktreeCommitDraft(operationStore, row.draft)

    await act(() => result.current.handleGenerate({ sourceControlAiResolvedParams: AI_PARAMS }))

    expect(operationStore.getState().draft).toBe(row.expected)
  })

  it('keeps a whitespace-only draft when the run was cancelled', async () => {
    let finish: (value: { success: true; message: string }) => void = () => {}
    mocks.generate.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    const { operationStore, result } = renderGeneration()
    writeWorktreeCommitDraft(operationStore, '\n')

    let running: Promise<void> = Promise.resolve()
    act(() => {
      running = result.current.handleGenerate({
        sourceControlAiResolvedParams: AI_PARAMS
      })
    })
    act(() => result.current.handleCancelGenerate())
    await act(async () => {
      finish({ success: true, message: GENERATED })
      await running
    })

    expect(operationStore.getState().draft).toBe('\n')
  })

  it.each([
    { name: 'a whitespace-only draft', draft: '\n  ', expected: GENERATED },
    { name: 'typed text', draft: 'my own subject', expected: 'my own subject' }
  ])('hydrates a stored result into $name only when it holds no text', (row) => {
    const operationStore = getWorktreeOperationStore(worktreeId, null, undefined)
    writeWorktreeCommitDraft(operationStore, row.draft)
    const running = createRunningCommitMessageGenerationRecord({
      worktreeId,
      worktreePath: `/repo/${worktreeId}`,
      requestId: 1,
      runtimeTarget: { kind: 'local' }
    })
    useAppStore.getState().setCommitMessageGenerationRecord(worktreeId, {
      ...running,
      status: 'succeeded',
      message: GENERATED
    })

    renderGeneration()

    expect(operationStore.getState().draft).toBe(row.expected)
    expect(useAppStore.getState().commitMessageGenerationRecords[worktreeId]?.hydrated).toBe(true)
  })

  it('unwraps Electron IPC error details when commit message generation rejects', async () => {
    mocks.generate.mockRejectedValue(
      new Error(
        "Error invoking remote method 'git:generateCommitMessage': Error: Worktree not registered"
      )
    )
    const { operationStore, result } = renderGeneration()

    await act(() => result.current.handleGenerate({ sourceControlAiResolvedParams: AI_PARAMS }))

    expect(operationStore.getState().generateError).toBe('Worktree not registered')
    expect(useAppStore.getState().commitMessageGenerationRecords[worktreeId]?.error).toBe(
      'Worktree not registered'
    )
  })

  it('falls back to the default message when a rejected IPC error has no detail', async () => {
    mocks.generate.mockRejectedValue(
      new Error("Error invoking remote method 'git:generateCommitMessage': Error:")
    )
    const { operationStore, result } = renderGeneration()

    await act(() => result.current.handleGenerate({ sourceControlAiResolvedParams: AI_PARAMS }))

    expect(operationStore.getState().generateError).toBe('Failed to generate commit message')
    expect(useAppStore.getState().commitMessageGenerationRecords[worktreeId]?.error).toBe(
      'Failed to generate commit message'
    )
  })
})
