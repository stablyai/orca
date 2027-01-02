// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEVICE_STORE_MAX_VALUE_LENGTH,
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../device-store/device-store-value-codec'
import {
  flushDurableDraftFields,
  readDurableDraftFields,
  useDurableDraftField
} from '../../drafts/durable-draft-fields'
import {
  draftTextHash,
  splitDraftRowKey,
  workspaceDraftRowKey
} from '../../drafts/durable-draft-rows'
import { publishPageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { matchesSentCommitMessage, useSentCommit } from './use-sent-commit'

function createInMemoryDeviceStore() {
  const rows = new Map<string, string>()
  let gatedStoreKey: string | null = null
  let releaseGatedRead: (() => void) | null = null
  let failReadStoreKey: string | null = null

  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) => {
      if (gatedStoreKey !== null && keys.includes(gatedStoreKey)) {
        await new Promise<void>((resolve) => {
          releaseGatedRead = resolve
        })
      }
      if (failReadStoreKey !== null && keys.includes(failReadStoreKey)) {
        return { status: 'unavailable' }
      }
      return {
        status: 'ok',
        values: keys.map((key) => rows.get(key) ?? null)
      }
    },
    write: async (_table, ops) => {
      for (const { key, value } of ops) {
        if (value !== null && value.length > DEVICE_STORE_MAX_VALUE_LENGTH) {
          return { written: false, refusal: 'too-large' }
        }
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  })

  return {
    rows,
    readRaw(rowKey: string) {
      return rows.get(splitDraftRowKey(rowKey).storeKey) ?? null
    },
    writeRaw(rowKey: string, encoded: string) {
      rows.set(splitDraftRowKey(rowKey).storeKey, encoded)
    },
    readDecoded(rowKey: string) {
      const raw = rows.get(splitDraftRowKey(rowKey).storeKey)
      return raw === undefined ? null : decodeDeviceStoreValue(raw)
    },
    gateRead(rowKey: string) {
      gatedStoreKey = splitDraftRowKey(rowKey).storeKey
    },
    releaseRead() {
      gatedStoreKey = null
      releaseGatedRead?.()
      releaseGatedRead = null
    },
    failReadsFor(rowKey: string | null) {
      failReadStoreKey = rowKey === null ? null : splitDraftRowKey(rowKey).storeKey
    }
  }
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()-_=+[]{}'

function makeHighEntropyText(length: number, seed = 0x12345678): string {
  let state = seed >>> 0
  const chars: string[] = []
  for (let i = 0; i < length; i += 1) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    chars.push(ALPHABET[(state >>> 0) % ALPHABET.length]!)
  }
  return chars.join('')
}

function makeMessageInEncodedRange(minEncoded: number, maxEncoded: number): string {
  let low = 200_000
  let high = 600_000
  while (low <= high) {
    const mid = (low + high) >>> 1
    const candidate = makeHighEntropyText(mid)
    const encodedLen = encodeDeviceStoreValue({ message: candidate }).length
    if (encodedLen > maxEncoded) {
      high = mid - 1
    } else if (encodedLen < minEncoded) {
      low = mid + 1
    } else {
      return candidate
    }
  }
  throw new Error(`Could not construct message in encoded range [${minEncoded}, ${maxEncoded}]`)
}

function commitKeys(worktreeId: string) {
  const scope = { hostId: 'host-a', worktreeId }
  return {
    messageKey: workspaceDraftRowKey('commit', scope, ''),
    sentKey: workspaceDraftRowKey('commit', scope, 'sent')
  }
}

afterEach(() => {
  publishPageDeviceStore(null)
})

describe('useSentCommit', () => {
  it('keeps doubled-over-cap and near-cap commit drafts on disk across a mid-commit close', async () => {
    const store = createInMemoryDeviceStore()
    const doubledOverCap = makeMessageInEncodedRange(
      Math.floor(DEVICE_STORE_MAX_VALUE_LENGTH * 0.6),
      Math.floor(DEVICE_STORE_MAX_VALUE_LENGTH * 0.7)
    )
    const nearCap = makeMessageInEncodedRange(
      DEVICE_STORE_MAX_VALUE_LENGTH - 40,
      DEVICE_STORE_MAX_VALUE_LENGTH
    )

    // Preconditions: each message fits once, doubled copy overflows, near-cap overflows with any extra field.
    expect(encodeDeviceStoreValue({ message: doubledOverCap }).length).toBeLessThanOrEqual(
      DEVICE_STORE_MAX_VALUE_LENGTH
    )
    expect(
      encodeDeviceStoreValue({
        message: doubledOverCap,
        sent: JSON.stringify({ id: 'w-doubled', message: doubledOverCap })
      }).length
    ).toBeGreaterThan(DEVICE_STORE_MAX_VALUE_LENGTH)
    expect(encodeDeviceStoreValue({ message: nearCap }).length).toBeLessThanOrEqual(
      DEVICE_STORE_MAX_VALUE_LENGTH
    )
    expect(
      encodeDeviceStoreValue({
        message: nearCap,
        sent: JSON.stringify({ id: 'w-near', messageHash: draftTextHash(nearCap) })
      }).length
    ).toBeGreaterThan(DEVICE_STORE_MAX_VALUE_LENGTH)

    for (const [tag, largeMessage] of [
      ['doubled', doubledOverCap],
      ['near-cap', nearCap]
    ] as const) {
      const keys = commitKeys(`wt-cap-${tag}`)
      let setMessage!: (next: string) => void
      let sentApi!: ReturnType<typeof useSentCommit>
      let beforeSendFinished = false

      const Harness = () => {
        const [, setMsg] = useDurableDraftField(keys.messageKey, 'message')
        setMessage = setMsg
        sentApi = useSentCommit(keys, {
          sendCommitRequest: async (_msg, beforeSend) => {
            await beforeSend(`write-${tag}`)
            beforeSendFinished = true
            // App closes before git.commit replies.
            return await new Promise<never>(() => {})
          },
          recoverCommitRequest: async () => false
        })
        return null
      }

      let tree!: ReturnType<typeof create>
      act(() => {
        tree = create(createElement(Harness))
      })
      await act(async () => {
        setMessage(largeMessage)
        await flushDurableDraftFields(keys.messageKey)
      })
      expect(store.readDecoded(keys.messageKey)).toEqual({ message: largeMessage })

      await act(async () => {
        void sentApi.sendCommitRequest(largeMessage)
        await Promise.resolve()
      })
      // Wait until beforeSend finishes flushing the sibling row.
      await act(async () => {
        await flushDurableDraftFields(keys.sentKey)
      })
      expect(beforeSendFinished).toBe(true)

      const persistedMessageRaw = store.readRaw(keys.messageKey)
      const persistedSentRaw = store.readRaw(keys.sentKey)
      expect(persistedMessageRaw).not.toBeNull()
      expect(persistedSentRaw).not.toBeNull()
      expect(store.readDecoded(keys.messageKey)).toEqual({ message: largeMessage })
      expect(store.readDecoded(keys.sentKey)).toEqual({
        sent: JSON.stringify({ id: `write-${tag}`, messageHash: draftTextHash(largeMessage) })
      })
      act(() => tree.unmount())

      // Simulate cold reopen after failed commit: fresh rows seeded with exact persisted bytes.
      const failedKeys = commitKeys(`wt-reopen-failed-${tag}`)
      store.writeRaw(failedKeys.messageKey, persistedMessageRaw!)
      store.writeRaw(failedKeys.sentKey, persistedSentRaw!)

      let reopenedMessage = ''
      let reopenedApi!: ReturnType<typeof useSentCommit>
      const ReopenedFailed = () => {
        const [msg] = useDurableDraftField(failedKeys.messageKey, 'message')
        reopenedMessage = msg
        reopenedApi = useSentCommit(failedKeys, {
          sendCommitRequest: async () => ({ recovered: false }),
          recoverCommitRequest: async () => false
        })
        return null
      }
      act(() => {
        tree = create(createElement(ReopenedFailed))
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(reopenedMessage).toBe(largeMessage)
      expect(reopenedApi.sentCommit).toEqual({
        id: `write-${tag}`,
        messageHash: draftTextHash(largeMessage)
      })

      let outcome!: { wasMade: boolean; isLatest: boolean }
      await act(async () => {
        outcome = await reopenedApi.recoverCommitRequest(`write-${tag}`)
        await flushDurableDraftFields(failedKeys.sentKey)
      })
      expect(outcome).toEqual({ wasMade: false, isLatest: true })
      expect(reopenedMessage).toBe(largeMessage)
      expect(store.readDecoded(failedKeys.messageKey)).toEqual({ message: largeMessage })
      expect(store.readDecoded(failedKeys.sentKey)).toBeNull()
      act(() => tree.unmount())

      // Simulate cold reopen after succeeded commit: matching hash clears, edited text stays.
      const madeKeys = commitKeys(`wt-reopen-made-${tag}`)
      store.writeRaw(madeKeys.messageKey, persistedMessageRaw!)
      store.writeRaw(madeKeys.sentKey, persistedSentRaw!)

      let madeMessage = ''
      let madeApi!: ReturnType<typeof useSentCommit>
      const ReopenedMade = () => {
        const [msg] = useDurableDraftField(madeKeys.messageKey, 'message')
        madeMessage = msg
        madeApi = useSentCommit(madeKeys, {
          sendCommitRequest: async () => ({ recovered: false }),
          recoverCommitRequest: async () => true
        })
        return null
      }
      act(() => {
        tree = create(createElement(ReopenedMade))
      })
      await act(async () => {
        await Promise.resolve()
      })
      expect(madeApi.sentCommit).toEqual({
        id: `write-${tag}`,
        messageHash: draftTextHash(largeMessage)
      })
      expect(matchesSentCommitMessage(madeApi.sentCommit!, madeMessage)).toBe(true)
      expect(matchesSentCommitMessage(madeApi.sentCommit!, `${madeMessage} edited`)).toBe(false)

      await act(async () => {
        outcome = await madeApi.recoverCommitRequest(`write-${tag}`)
        await flushDurableDraftFields(madeKeys.sentKey)
      })
      expect(outcome).toEqual({ wasMade: true, isLatest: true })
      expect(store.readDecoded(madeKeys.sentKey)).toBeNull()
      act(() => tree.unmount())
    }
  })

  it('recovers and clears legacy sent records saved inside the message row before upgrade', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-legacy')
    store.writeRaw(
      keys.messageKey,
      encodeDeviceStoreValue({
        message: 'Legacy commit message',
        sent: JSON.stringify({ id: 'legacy-write-1', message: 'Legacy commit message' })
      })
    )

    let message = ''
    let api!: ReturnType<typeof useSentCommit>
    const Harness = () => {
      const [msg] = useDurableDraftField(keys.messageKey, 'message')
      message = msg
      api = useSentCommit(keys, {
        sendCommitRequest: async () => ({ recovered: false }),
        recoverCommitRequest: async () => true
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(message).toBe('Legacy commit message')
    expect(api.sentCommit).toEqual({
      id: 'legacy-write-1',
      messageHash: draftTextHash('Legacy commit message')
    })
    expect(matchesSentCommitMessage(api.sentCommit!, message)).toBe(true)

    let outcome!: { wasMade: boolean; isLatest: boolean }
    await act(async () => {
      outcome = await api.recoverCommitRequest('legacy-write-1')
      await flushDurableDraftFields(keys.messageKey)
    })
    expect(outcome).toEqual({ wasMade: true, isLatest: true })
    expect(store.readDecoded(keys.messageKey)).toEqual({ message: 'Legacy commit message' })
    expect(api.sentCommit).toBeNull()
    act(() => tree.unmount())
  })

  // Race: sent row loads and recovers while the separate message row is still reading from disk.
  it('waits for the message row to finish loading before resolving a made recovery', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-load-race')
    const messageText = 'Commit made while app was closed'
    store.writeRaw(keys.messageKey, encodeDeviceStoreValue({ message: messageText }))
    store.writeRaw(
      keys.sentKey,
      encodeDeviceStoreValue({
        sent: JSON.stringify({ id: 'race-write-1', messageHash: draftTextHash(messageText) })
      })
    )
    store.gateRead(keys.messageKey)

    let api!: ReturnType<typeof useSentCommit>
    const Harness = () => {
      useDurableDraftField(keys.messageKey, 'message')
      api = useSentCommit(keys, {
        sendCommitRequest: async () => ({ recovered: false }),
        recoverCommitRequest: async () => true
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.sentCommit).toEqual({
      id: 'race-write-1',
      messageHash: draftTextHash(messageText)
    })

    let settled = false
    let outcome!: { wasMade: boolean; isLatest: boolean }
    const recovery = api.recoverCommitRequest('race-write-1').then((res) => {
      settled = true
      outcome = res
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    // Must not resolve while the message row is still unread.
    expect(settled).toBe(false)
    expect(readDurableDraftFields(keys.messageKey).message).toBeUndefined()

    await act(async () => {
      store.releaseRead()
      await recovery
    })
    expect(settled).toBe(true)
    expect(outcome).toEqual({ wasMade: true, isLatest: true })
    expect(readDurableDraftFields(keys.messageKey).message).toBe(messageText)
    act(() => tree.unmount())
  })

  it('awaits pending debounced message edits in beforeSend before dispatching git.commit', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-debounced-before-send')
    let setMessage!: (next: string) => void
    let api!: ReturnType<typeof useSentCommit>
    let persistedAtSendTime: unknown = 'UNSET'

    const Harness = () => {
      const [, setMsg] = useDurableDraftField(keys.messageKey, 'message')
      setMessage = setMsg
      api = useSentCommit(keys, {
        sendCommitRequest: async (_msg, beforeSend) => {
          await beforeSend('debounced-write-1')
          persistedAtSendTime = store.readDecoded(keys.messageKey)
          return { recovered: false }
        },
        recoverCommitRequest: async () => false
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })
    // Do not flush messageKey before sending: beforeSend must flush and await the pending edit.
    await act(async () => {
      setMessage('Typed right before tapping Commit')
      await api.sendCommitRequest('Typed right before tapping Commit')
    })

    expect(persistedAtSendTime).toEqual({ message: 'Typed right before tapping Commit' })
    act(() => tree.unmount())
  })

  it('clears superseded legacy sent records when forgetting a newer sent row', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-both-rows')
    store.writeRaw(
      keys.messageKey,
      encodeDeviceStoreValue({
        message: 'Same commit text',
        sent: JSON.stringify({ id: 'old-legacy', message: 'Same commit text' })
      })
    )
    store.writeRaw(
      keys.sentKey,
      encodeDeviceStoreValue({
        sent: JSON.stringify({ id: 'new-sent', messageHash: draftTextHash('Same commit text') })
      })
    )

    let api!: ReturnType<typeof useSentCommit>
    const Harness = () => {
      useDurableDraftField(keys.messageKey, 'message')
      api = useSentCommit(keys, {
        sendCommitRequest: async () => ({ recovered: false }),
        recoverCommitRequest: async () => false
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.sentCommit).toEqual({
      id: 'new-sent',
      messageHash: draftTextHash('Same commit text')
    })

    let outcome!: { wasMade: boolean; isLatest: boolean }
    await act(async () => {
      outcome = await api.recoverCommitRequest('new-sent')
      await Promise.all([
        flushDurableDraftFields(keys.sentKey),
        flushDurableDraftFields(keys.messageKey)
      ])
    })
    expect(outcome).toEqual({ wasMade: false, isLatest: true })
    expect(api.sentCommit).toBeNull()
    expect(store.readDecoded(keys.sentKey)).toBeNull()
    expect(store.readDecoded(keys.messageKey)).toEqual({ message: 'Same commit text' })
    act(() => tree.unmount())
  })

  // Race: a failed recovery of the sibling row runs before messageKey loads an older legacy sent record.
  it('waits for messageKey on failed recovery so an unread legacy sent record is cleared too', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-failed-vs-unread-legacy')
    store.writeRaw(
      keys.messageKey,
      encodeDeviceStoreValue({
        message: 'Retried commit text',
        sent: JSON.stringify({ id: 'older-made-legacy', message: 'Retried commit text' })
      })
    )
    store.writeRaw(
      keys.sentKey,
      encodeDeviceStoreValue({
        sent: JSON.stringify({
          id: 'newer-failed-sent',
          messageHash: draftTextHash('Retried commit text')
        })
      })
    )
    store.gateRead(keys.messageKey)

    let api!: ReturnType<typeof useSentCommit>
    const Harness = () => {
      useDurableDraftField(keys.messageKey, 'message')
      api = useSentCommit(keys, {
        sendCommitRequest: async () => ({ recovered: false }),
        recoverCommitRequest: async () => false
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.sentCommit).toEqual({
      id: 'newer-failed-sent',
      messageHash: draftTextHash('Retried commit text')
    })

    let settled = false
    let outcome!: { wasMade: boolean; isLatest: boolean }
    const recovery = api.recoverCommitRequest('newer-failed-sent').then((res) => {
      settled = true
      outcome = res
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(settled).toBe(false)

    await act(async () => {
      store.releaseRead()
      await recovery
      await Promise.all([
        flushDurableDraftFields(keys.sentKey),
        flushDurableDraftFields(keys.messageKey)
      ])
    })
    expect(settled).toBe(true)
    expect(outcome).toEqual({ wasMade: false, isLatest: true })
    expect(api.sentCommit).toBeNull()
    expect(store.readDecoded(keys.sentKey)).toBeNull()
    expect(store.readDecoded(keys.messageKey)).toEqual({ message: 'Retried commit text' })
    act(() => tree.unmount())
  })

  // Race: legacy messageKey.sent loads before sentKey (which holds a newer commit) finishes reading.
  it('waits for sentKey before treating a legacy recovery as latest', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-legacy-vs-unread-sent')
    store.writeRaw(
      keys.messageKey,
      encodeDeviceStoreValue({
        message: '  Trimmed message  ',
        sent: JSON.stringify({ id: 'old-legacy', message: 'Trimmed message' })
      })
    )
    store.writeRaw(
      keys.sentKey,
      encodeDeviceStoreValue({
        sent: JSON.stringify({ id: 'newer-write', messageHash: draftTextHash('Newer message') })
      })
    )
    store.gateRead(keys.sentKey)

    let api!: ReturnType<typeof useSentCommit>
    const Harness = () => {
      useDurableDraftField(keys.messageKey, 'message')
      api = useSentCommit(keys, {
        sendCommitRequest: async () => ({ recovered: false }),
        recoverCommitRequest: async () => true
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(api.sentCommit).toEqual({
      id: 'old-legacy',
      messageHash: draftTextHash('Trimmed message')
    })

    let settled = false
    let outcome!: { wasMade: boolean; isLatest: boolean }
    const recovery = api.recoverCommitRequest('old-legacy').then((res) => {
      settled = true
      outcome = res
    })
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(settled).toBe(false)

    await act(async () => {
      store.releaseRead()
      await recovery
    })
    expect(settled).toBe(true)
    expect(outcome).toEqual({ wasMade: true, isLatest: false })
    expect(api.sentCommit).toEqual({
      id: 'newer-write',
      messageHash: draftTextHash('Newer message')
    })
    act(() => tree.unmount())
  })

  // Race: a failed row load in recoverCommitRequest must not clear awaitedIdRef for a newer send.
  it('does not clear awaitedIdRef for a newer in-flight commit when an older recovery load fails', async () => {
    const store = createInMemoryDeviceStore()
    const keys = commitKeys('wt-awaited-id-race')
    store.writeRaw(
      keys.sentKey,
      encodeDeviceStoreValue({
        sent: JSON.stringify({ id: 'old-id', messageHash: draftTextHash('Old message') })
      })
    )
    store.failReadsFor(keys.messageKey)

    let releaseRecover!: (made: boolean) => void
    let releaseSend!: () => void
    let recoverCalls = 0
    let api!: ReturnType<typeof useSentCommit>

    const Harness = () => {
      useDurableDraftField(keys.messageKey, 'message')
      api = useSentCommit(keys, {
        sendCommitRequest: async (_msg, beforeSend) => {
          await beforeSend('new-id')
          await new Promise<void>((resolve) => {
            releaseSend = resolve
          })
          return { recovered: false }
        },
        recoverCommitRequest: async () => {
          recoverCalls += 1
          return await new Promise<boolean>((resolve) => {
            releaseRecover = resolve
          })
        }
      })
      return null
    }

    let tree!: ReturnType<typeof create>
    act(() => {
      tree = create(createElement(Harness))
    })
    await act(async () => {
      await Promise.resolve()
    })

    const oldRecovery = api.recoverCommitRequest('old-id')
    await act(async () => {
      void api.sendCommitRequest('New message')
      await Promise.resolve()
    })

    let oldOutcome!: { wasMade: boolean; isLatest: boolean }
    await act(async () => {
      releaseRecover(true)
      oldOutcome = await oldRecovery
    })
    expect(oldOutcome).toEqual({ wasMade: true, isLatest: false })

    // Because 'new-id' is still awaited by sendCommitRequest, recovering 'new-id' must be skipped.
    let duplicateRecovery!: { wasMade: boolean; isLatest: boolean }
    await act(async () => {
      duplicateRecovery = await api.recoverCommitRequest('new-id')
    })
    expect(duplicateRecovery).toEqual({ wasMade: false, isLatest: false })
    expect(recoverCalls).toBe(1)

    await act(async () => {
      releaseSend()
      await Promise.resolve()
    })
    act(() => tree.unmount())
  })
})
