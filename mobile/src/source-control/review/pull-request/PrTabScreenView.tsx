import { PrChecksScreen } from './checks/PrChecksScreen'
import { PrCommentsScreen } from './comments/PrCommentsScreen'
import { PrFilesScreen } from './files/PrFilesScreen'
import type { ScreenProps } from './pr-tab-screen-frame'
import type { PrTabScreen as PrTabScreenKind } from './use-mobile-pr-tab'

// The screen a PR tab row opens, shared by the Source Control hub and the diff-review dock.
export function PrTabScreenView({ screen, ...props }: ScreenProps & { screen: PrTabScreenKind }) {
  switch (screen) {
    case 'checks':
      return <PrChecksScreen {...props} />
    case 'comments':
      return <PrCommentsScreen {...props} />
    case 'files':
      return <PrFilesScreen {...props} />
  }
}
