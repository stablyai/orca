import type { CustomAppIconImportResult } from '../../../shared/app-lifecycle/identity/app-icon'
import type { LocalModelProviderIcons } from '../../../shared/native-chat/input/session-options/model-provider-icons'

export type AppIconApi = {
  importCustom: () => Promise<CustomAppIconImportResult | null>
  readCustomPreview: () => Promise<string | null>
  readModelProviders?: () => Promise<LocalModelProviderIcons>
  removeCustom: () => Promise<void>
}
