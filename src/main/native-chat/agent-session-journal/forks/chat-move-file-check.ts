// Runs in a journal reader worker: reads a received chat as its import will, and writes nothing.
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { check, readMoveManifest } from './chat-move-manifest'
import { ChatMoveReader } from './chat-move-rows'

export type ReceivedChat = {
  path: string
  file: ChatMoveFile
  sessionId: string
  installationId: string
}

export function checkReceivedChat({ path, file, sessionId, installationId }: ReceivedChat): void {
  const fd = openSync(path, 'r')
  const read = (at: number, size: number) => {
    const bytes = Buffer.allocUnsafe(size)
    check(readSync(fd, bytes, 0, size, at) === size)
    return bytes
  }
  let manifest: ReturnType<typeof readMoveManifest>
  try {
    // The last piece already checked the sum.
    const end = file.byteLength - 4
    check(end > 0 && fstatSync(fd).size === file.byteLength)
    const size = read(end, 4).readUInt32LE()
    check(size < end)
    manifest = readMoveManifest(read(end - size, size).toString(), end - size)
  } finally {
    closeSync(fd)
  }
  const { rowBytes, names, root, windows } = manifest
  const movedFrom = { sessionId, installationId, label: '' }
  const assets = { rowBytes, paths: { root, windows, names }, files: [] }
  const reader = new ChatMoveReader({ path, file, movedFrom, assets }, root)
  try {
    const seen = new Set<string>()
    for (let row = reader.next(Infinity); row; row = reader.next(Infinity)) {
      const id = agentJournalItemKey(row.identity)
      check(!seen.has(id))
      seen.add(id)
      reader.acceptRow()
    }
    check(reader.place.ended)
  } finally {
    reader.close()
  }
}
