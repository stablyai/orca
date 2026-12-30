import { ipcRenderer } from 'electron'
import {
  BROWSER_AGENT_PREVIEW_CAPTURE_CHANNEL,
  type BrowserAgentPreviewCaptureArgs,
  type BrowserAgentPreviewFrame
} from '#shared/browser/automation/browser-agent-preview-contract'
import type { PreloadApi } from '../../api-types'

export const browserAgentPreviewApi = {
  captureAgentPreview: (
    args: BrowserAgentPreviewCaptureArgs
  ): Promise<BrowserAgentPreviewFrame | null> =>
    ipcRenderer.invoke(BROWSER_AGENT_PREVIEW_CAPTURE_CHANNEL, args)
} satisfies Partial<PreloadApi['browser']>
