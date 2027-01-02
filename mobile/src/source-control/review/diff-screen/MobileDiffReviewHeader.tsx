import { useRef, useState, type ReactNode } from 'react'
import type { HostInstance } from 'react-native'
import { ChevronLeft, MoreHorizontal } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { NavBar, NavBarTitleButton } from '../../../components/nav-bar/NavBar'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../../components/nav-bar/PullDownMenu'

type Props = {
  /** The ⋯ menu's actions. */
  actions: ActionSheetAction[]
  /** The current file's name, or null before a file is showing. */
  fileName: string | null
  subtitle: string
  /** Before the subtitle, cut first when the line runs long. */
  subtitleLead?: string
  onBack: () => void
  onOpenFiles: () => void
  /** Before ⋯, where the buttons stand in the side strip. */
  railButtons?: ReactNode
}

export function MobileDiffReviewHeader({
  actions,
  fileName,
  subtitle,
  subtitleLead,
  onBack,
  onOpenFiles,
  railButtons
}: Props) {
  const t = useMobileTranslation()
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
      <NavBar
        leading={
          <NavBarButton
            icon={ChevronLeft}
            onPress={onBack}
            accessibilityLabel={t('common.back', 'Back')}
          />
        }
        {...(fileName
          ? {
              center: (
                <NavBarTitleButton
                  title={fileName}
                  fileTitle
                  subtitle={subtitle}
                  subtitleLead={subtitleLead}
                  onPress={onOpenFiles}
                  accessibilityLabel={t(
                    'components.diffReviewHeader.jumpToFile',
                    '{{fileName}}, jump to another file',
                    { fileName }
                  )}
                />
              )
            }
          : { title: t('components.diffReviewHeader.title', 'Changes') })}
        trailing={
          <>
            {railButtons}
            <NavBarButton
              ref={moreRef}
              icon={MoreHorizontal}
              onPress={() => setMenuOpen(true)}
              active={menuOpen}
              accessibilityLabel={t(
                'components.diffReviewHeader.openReviewActions',
                'Open review actions'
              )}
            />
          </>
        }
      />
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={[actions]}
        onClose={() => setMenuOpen(false)}
      />
    </>
  )
}
