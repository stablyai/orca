import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import {
  NativeVerbError,
  type NativeVerbReason,
  type NativeVerbs
} from '../../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { useDocumentOpener } from './document-opener.web'
import {
  DocumentHostOutdatedError,
  DocumentOpenRefusedError,
  type DocumentOpener
} from './document-opener-contract'

const openPdf = vi.hoisted(() => vi.fn<NativeVerbs['openPdf']>())
vi.mock('../../mobile-web-shell/bridge/native-capabilities/use-native-verbs', async (load) => ({
  ...(await load<object>()),
  useNativeVerbs: () => ({ canOpenPdf: true, openPdf, cancelPdf: async () => {} })
}))
vi.mock('../../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined
}))

const outside = {
  terminalArtifact: {
    source: 'terminalArtifact' as const,
    worktreeId: 'wt-1',
    absolutePath: '/Users/me/out.pdf',
    grantId: 'grant-1',
    readOnly: true as const
  }
}

function pdfOpener(): DocumentOpener {
  let opener: DocumentOpener | null = null
  function Probe() {
    opener = useDocumentOpener('pdf')
    return null
  }
  act(() => {
    create(createElement(Probe))
  })
  if (!opener) {
    throw new Error('the shell grants native.pdf.view in this test')
  }
  return opener
}

async function refusalFor(reason: NativeVerbReason): Promise<unknown> {
  openPdf.mockRejectedValueOnce(new NativeVerbError(reason, 'shell text'))
  return pdfOpener()
    .open(outside)
    .catch((error: unknown) => error)
}

describe('useDocumentOpener for a file outside the workspace', () => {
  it('sends the grant and what renews it, not preview-only fields', async () => {
    openPdf.mockResolvedValueOnce()
    await pdfOpener().open(outside)
    expect(openPdf).toHaveBeenLastCalledWith({
      terminalArtifact: {
        worktreeId: 'wt-1',
        absolutePath: '/Users/me/out.pdf',
        grantId: 'grant-1'
      }
    })
  })

  it('asks for an app update when an older shell refuses the params', async () => {
    const error = await refusalFor('native_verb_params')
    expect(error).toBeInstanceOf(DocumentOpenRefusedError)
    expect(error).toMatchObject({
      message: 'Update Orca Mobile to open this file on your phone'
    })
  })

  it('asks for a desktop update when the host lacks granted chunk reads', async () => {
    expect(await refusalFor('native_pdf_host_outdated')).toBeInstanceOf(DocumentHostOutdatedError)
  })

  it('offers Retry for a changed file but not for an expired link or an empty file', async () => {
    const changed = await refusalFor('native_file_changed')
    expect(changed).not.toBeInstanceOf(DocumentOpenRefusedError)
    expect(changed).toMatchObject({ message: 'File changed during download. Retry the preview' })
    expect(await refusalFor('native_file_link_expired')).toMatchObject({
      message: 'This link expired. Tap it again in the conversation'
    })
    expect(await refusalFor('native_file_link_expired')).toBeInstanceOf(DocumentOpenRefusedError)
    expect(await refusalFor('native_file_empty')).toBeInstanceOf(DocumentOpenRefusedError)
  })
})
