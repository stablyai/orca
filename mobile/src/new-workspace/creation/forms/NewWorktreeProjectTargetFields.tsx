import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { HostKindIcon } from '../../../components/icons/HostKindIcon'
import { SheetField } from '../../../ui/components/sheet-form'
import { Text } from '../../../ui/components/Text'
import { View } from '../../../ui/primitives'
import { NewWorkspaceSelectField } from './NewWorkspaceSelectField'

type Selection = { label: string; detail?: string }

/** The form's "Where" group: which project, and which host it runs on. */
export function NewWorktreeProjectTargetFields({
  project,
  runTarget,
  projectBadgeColor,
  onOpenProject,
  onOpenRunTarget
}: {
  project: Selection | null
  runTarget: (Selection & { hostId: string }) | null
  projectBadgeColor: string | null
  onOpenProject: () => void
  onOpenRunTarget: (() => void) | undefined
}) {
  const t = useMobileTranslation()
  const projectTitle = t('components.newWorktreeProjectTargetFields.project', 'Project')
  const runOnTitle = t('components.newWorktreeProjectTargetFields.runOn', 'Run on')
  const projectValue =
    project?.label ??
    t('components.newWorktreeProjectTargetFields.selectProject', 'Select a project')
  const runTargetValue =
    runTarget?.label ??
    t('components.newWorktreeProjectTargetFields.selectRunTarget', 'Select a run target')
  // The form's 16 inset and top give the header ListSection's plain-header place (px-4, pt-4).
  return (
    <View>
      <View className="pb-2">
        <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
          {t('components.newWorktreeProjectTargetFields.where', 'Where')}
        </Text>
      </View>
      <View className="gap-6">
        <SheetField label={projectTitle}>
          <NewWorkspaceSelectField
            value={projectValue}
            placeholder={project === null}
            leading={
              projectBadgeColor ? (
                // The repo's own badge colour (domain), as on desktop.
                <View
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: projectBadgeColor }}
                />
              ) : null
            }
            onPress={onOpenProject}
            accessibilityLabel={`${projectTitle}, ${projectValue}`}
          />
        </SheetField>
        <SheetField label={runOnTitle}>
          <NewWorkspaceSelectField
            value={runTargetValue}
            placeholder={runTarget === null}
            leading={<HostKindIcon hostId={runTarget?.hostId} size={20} />}
            // A run target belongs to a project; until one is picked there is nothing to choose.
            disabled={project === null}
            onPress={onOpenRunTarget}
            accessibilityLabel={`${runOnTitle}, ${runTargetValue}`}
          />
        </SheetField>
      </View>
    </View>
  )
}
