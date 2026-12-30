import type { Translate } from '@/i18n/use-translate'
import type { Space } from '@/lib/spaces/space-layout'

export const spaceName = (space: Space, t: Translate): string =>
  space.name || t('sidebar.spaces.defaultName', 'Main')
