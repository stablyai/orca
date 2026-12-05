import type {
  ShortcutConnectResult,
  ShortcutConnectionStatus,
  ShortcutStoryPreviewResult
} from '../../../shared/shortcut/shortcut-story-preview'

export type ShortcutApi = {
  status: () => Promise<ShortcutConnectionStatus>
  connect: (args: { apiToken: string }) => Promise<ShortcutConnectResult>
  disconnect: () => Promise<void>
  getStoryPreview: (args: {
    storyId: number
    workspaceSlug: string | null
  }) => Promise<ShortcutStoryPreviewResult>
}
