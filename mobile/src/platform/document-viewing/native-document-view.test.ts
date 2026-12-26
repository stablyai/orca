import { describe, expect, it, vi } from 'vitest'

const fsState = vi.hoisted(() => {
  let runSeq = 0
  const files = new Map<string, Uint8Array[]>()
  const deleted: string[] = []
  return {
    reset() {
      runSeq = 0
      files.clear()
      deleted.length = 0
    },
    nextFolder(name: string) {
      const prefix = `file:///cache/${name}/`
      for (const uri of files.keys()) {
        if (uri.startsWith(prefix)) {
          files.delete(uri)
        }
      }
      runSeq += 1
      return `${prefix}run-${runSeq}`
    },
    files,
    deleted
  }
})

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {},
  useNavigation: () => ({ isFocused: () => true })
}))

vi.mock('../../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client: null })
}))

vi.mock('expo-file-system', () => {
  class MockFile {
    readonly uri: string
    readonly contentUri: string
    readonly name: string
    constructor(dir: { uri: string }, name: string) {
      this.name = name
      this.uri = `${dir.uri}/${name}`
      this.contentUri = `content://test.FileSystemFileProvider/cached_expo_files/${this.uri.slice('file:///cache/'.length)}`
    }
    get exists(): boolean {
      return fsState.files.has(this.uri)
    }
    create(): void {
      fsState.files.set(this.uri, [])
    }
    open() {
      return {
        writeBytes: async (bytes: Uint8Array) => {
          fsState.files.get(this.uri)?.push(bytes)
        },
        writeBytesSync: (bytes: Uint8Array) => {
          fsState.files.get(this.uri)?.push(bytes)
        },
        close: () => {}
      }
    }
    delete(): void {
      fsState.files.delete(this.uri)
      fsState.deleted.push(this.uri)
    }
    async copy(destination: MockFile): Promise<void> {
      const existing = fsState.files.get(this.uri)
      if (!existing) {
        throw new Error('source missing')
      }
      fsState.files.set(destination.uri, [...existing])
    }
  }
  class MockDirectory {
    readonly uri: string
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}/${name}`
    }
    get exists(): boolean {
      return false
    }
    create(): void {}
    delete(): void {}
  }
  return {
    File: MockFile,
    Directory: MockDirectory,
    Paths: { cache: { uri: 'file:///cache' } }
  }
})

vi.mock('../media-picking/native-media-device', () => ({
  freshCacheFolder: (name: string) => ({ uri: fsState.nextFolder(name) }),
  discardUnreturnedMediaFile: (file: { delete: () => void }) => {
    file.delete()
  }
}))

import {
  documentViewParamsSchema,
  readBridgeNativeVerbCall
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import { pdfViewParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-pdf-verbs'

describe('document bridge verb schema boundary', () => {
  it('accepts allowlisted Office extensions case-insensitively and rejects traversal or non-Office paths', () => {
    for (const relativePath of [
      'docs/report.docx',
      'decks/Q4.PPTX',
      'sheets/budget.xlsx',
      'legacy/notes.doc',
      'legacy/slides.ppt',
      'legacy/data.xls'
    ]) {
      expect(
        documentViewParamsSchema.safeParse({ action: 'open', worktreeId: 'wt-1', relativePath })
          .success
      ).toBe(true)
    }

    for (const relativePath of [
      'spec.pdf',
      'index.html',
      '.docx',
      '../secret.docx',
      'docs/../secret.docx',
      '/etc/report.docx',
      'C:\\Users\\report.docx',
      'docs/report\0.docx'
    ]) {
      expect(
        documentViewParamsSchema.safeParse({ action: 'open', worktreeId: 'wt-1', relativePath })
          .success
      ).toBe(false)
    }

    // Legacy PDF verb stays PDF-only for mixed-version shells.
    expect(
      pdfViewParamsSchema.safeParse({
        action: 'open',
        worktreeId: 'wt-1',
        relativePath: 'spec.pdf'
      }).success
    ).toBe(true)
    expect(
      pdfViewParamsSchema.safeParse({
        action: 'open',
        worktreeId: 'wt-1',
        relativePath: 'report.docx'
      }).success
    ).toBe(false)

    // A chat attachment opens only from the host's attachment store, and only as its verb's type.
    const store = '/Users/me/Library/agent-session-attachments/12345678-1234-1234-1234-123456789abc'
    const attachment = (attachmentPath: string) => ({ action: 'open', attachmentPath })
    expect(pdfViewParamsSchema.safeParse(attachment(`${store}/spec.pdf`)).success).toBe(true)
    expect(documentViewParamsSchema.safeParse(attachment(`${store}/deck.pptx`)).success).toBe(true)
    for (const attachmentPath of [
      '/Users/me/Downloads/spec.pdf',
      `${store}/../../secrets/spec.pdf`,
      `${store}/deck.pptx`
    ]) {
      expect(pdfViewParamsSchema.safeParse(attachment(attachmentPath)).success).toBe(false)
    }

    // Ungranted shells refuse native.document.view explicitly without touching native.pdf.view.
    expect(
      readBridgeNativeVerbCall({
        method: 'native.document.view',
        granted: ['native.pdf.view'],
        params: { action: 'open', worktreeId: 'wt-1', relativePath: 'report.docx' }
      })
    ).toMatchObject({ ok: false, refusal: 'ungranted' })
  })
})
