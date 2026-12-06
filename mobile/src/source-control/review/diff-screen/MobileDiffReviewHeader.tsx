import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { ChevronLeft, MoreHorizontal } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { ActionSheetAction } from '../../../components/sheets/ActionSheetModal'
import { NavBar, NavBarTitleButton } from '../../../components/nav-bar/NavBar'
import { IconButton } from '../../../ui/components/IconButton'
import { Menu } from '../../../ui/components/Menu'
import { View } from '../../../ui/primitives'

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
}

export function MobileDiffReviewHeader({
  actions,
  fileName,
  subtitle,
  subtitleLead,
  onBack,
  onOpenFiles
}: Props) {
  const t = useMobileTranslation()
  const moreRef = useRef<HostInstance>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
      <NavBar
        leading={
          <IconButton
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
          // The menu anchors to a host view; IconButton takes no ref.
          <View ref={moreRef} collapsable={false}>
            <IconButton
              icon={MoreHorizontal}
              onPress={() => setMenuOpen(true)}
              accessibilityLabel={t(
                'components.diffReviewHeader.openReviewActions',
                'Open review actions'
              )}
            />
          </View>
        }
      />
      <Menu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={[actions]}
        onClose={() => setMenuOpen(false)}
      />
    </>
  )
}
