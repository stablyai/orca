// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LocalLogTailChangedPayload } from '../../../../../../shared/file-content/local-log-tail-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from '../editor-panel-content-types'
import { useLocalLogTail } from './useLocalLogTail'

const tailListeners = new Set<(payload: LocalLogTailChangedPayload) => void>()
const readyListeners = new Set<(incarnation: string) => void>()
const startLocalLogTail =
  vi.fn<(args: { filePath: string; subscriptionId: string }) => Promise<void>>()
const stopLocalLogTail = vi.fn<(args: { subscriptionId: string }) => Promise<void>>()
const readLocalLogTail = vi.fn()

beforeEach(() => {
  tailListeners.clear()
  readyListeners.clear()
  startLocalLogTail.mockReset().mockResolvedValue(undefined)
  stopLocalLogTail.mockReset().mockResolvedValue(undefined)
  readLocalLogTail.mockReset().mockResolvedValue({
    reset: false,
    contentBase64: '',
    fileIdentity: '1:100',
    fileSize: 7,
    nextByteOffset: 7,
    hasMore: false
  })
  vi.stubGlobal('api', {
    fs: {
      startLocalLogTail,
      stopLocalLogTail,
      readLocalLogTail,
      onLocalLogTailChanged: (cb: (payload: LocalLogTailChangedPayload) => void) => {
        tailListeners.add(cb)
        return () => tailListeners.delete(cb)
      }
    },
    agentStatus: {
      onBackendReady: (cb: (incarnation: string) => void) => {
        readyListeners.add(cb)
        return () => readyListeners.delete(cb)
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const LOG_FILE: OpenFile = {
  id: 'log-1',
  worktreeId: 'wt-1',
  filePath: '/repo/agent.log',
  relativePath: '/repo/agent.log',
  language: 'plaintext',
  isDirty: false,
  mode: 'edit',
  readOnly: true,
  liveTail: true
}

it('re-subscribes active log tails and drains missed bytes after a backend restart', async () => {
  const { result, unmount } = renderHook(() => {
    const [fileContents, setFileContents] = useState<Record<string, FileContent>>({
      [LOG_FILE.id]: {
        content: 'line 1\n',
        isBinary: false,
        fileIdentity: '1:100'
      }
    })
    useLocalLogTail({
      openFiles: [LOG_FILE],
      fileContents,
      setFileContents,
      reloadContent: vi.fn()
    })
    return fileContents
  })

  await vi.waitFor(() => expect(startLocalLogTail).toHaveBeenCalledTimes(1))
  const firstSubId = startLocalLogTail.mock.calls[0]![0].subscriptionId

  readLocalLogTail.mockResolvedValueOnce({
    reset: false,
    contentBase64: Buffer.from('missed while restarting\n', 'utf8').toString('base64'),
    fileIdentity: '1:100',
    fileSize: 31,
    nextByteOffset: 31,
    hasMore: false
  })

  await act(async () => {
    readyListeners.forEach((cb) => cb('inc-2'))
  })

  await vi.waitFor(() => {
    expect(startLocalLogTail).toHaveBeenCalledTimes(2)
    expect(startLocalLogTail.mock.calls[1]![0]).toEqual({
      filePath: LOG_FILE.filePath,
      subscriptionId: firstSubId
    })
    expect(result.current[LOG_FILE.id]?.content).toBe('line 1\nmissed while restarting\n')
  })

  // Closing while a restart reacquire is still pending stops the subscription once start settles.
  const pendingRestart = Promise.withResolvers<void>()
  startLocalLogTail.mockReturnValueOnce(pendingRestart.promise)
  act(() => {
    readyListeners.forEach((cb) => cb('inc-3'))
  })
  unmount()
  expect(stopLocalLogTail).not.toHaveBeenCalled()
  pendingRestart.resolve()
  await vi.waitFor(() =>
    expect(stopLocalLogTail).toHaveBeenCalledWith({ subscriptionId: firstSubId })
  )
})
