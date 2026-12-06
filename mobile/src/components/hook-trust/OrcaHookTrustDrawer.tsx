import { StyleSheet } from 'react-native'
import { Check, type LucideIcon } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { Translate } from '../../i18n/mobile-i18n'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'

export type OrcaHookTrustPrompt = {
  kind: 'setup' | 'archive'
  repoId: string
  repoName: string
  scriptContent: string
  contentHash: string
  previouslyApproved: boolean
  /** Same-id repos on several hosts: approvals stay per version and Always trust can't cover them. */
  versionOnly: boolean
  /** A folder owner's archive runs in the folder every workspace shares; null when the host can't name it. */
  sharedFolder?: string | null
  /** The workspace exists but its create skipped this branch's setup, which differs from what was approved. */
  review?: 'created-branch'
}

type Props = {
  visible: boolean
  prompt: OrcaHookTrustPrompt | null
  busy?: boolean
  allowAlwaysTrust?: boolean
  // Automations run unattended, so a one-time approval can't cover them.
  allowRunOnce?: boolean
  zIndex?: number
  onRunOnce: () => void
  onAlwaysTrust: () => void
  onDontRun: () => void
  onClose: () => void
}

// Prompt before untrusted repo-owned orca.yaml setup or archive runs; caller retains async persistence and the action.
export function OrcaHookTrustDrawer({
  visible,
  prompt,
  busy = false,
  allowAlwaysTrust = true,
  allowRunOnce = true,
  zIndex,
  onRunOnce,
  onAlwaysTrust,
  onDontRun,
  onClose
}: Props) {
  const t = useMobileTranslation()
  const copy = prompt ? hookTrustCopy(t, prompt) : null
  // Repo-wide trust is ignored for a repo id on several hosts, so only per-version approval is offered.
  const repoWideTrust = allowAlwaysTrust && prompt?.versionOnly !== true
  return (
    <BottomDrawer visible={visible && prompt != null} onClose={onClose} zIndex={zIndex}>
      {prompt && copy ? (
        <View>
          <View className="mb-3 gap-0.5 px-1">
            <Text variant="title">{copy.title}</Text>
            <Text variant="subhead" tone="muted">
              {copy.description}
            </Text>
          </View>

          <View
            className="mb-3 rounded-lg border-separator bg-card p-3"
            style={{ borderWidth: StyleSheet.hairlineWidth }}
          >
            <Text variant="footnote" tone="muted" className="mb-2">
              {copy.scriptLabel}
            </Text>
            <Text variant="mono">{prompt.scriptContent}</Text>
          </View>

          {repoWideTrust ? (
            <Text variant="footnote" tone="muted" className="mb-3 px-1">
              {t(
                'components.setupHookTrustDrawer.alwaysTrustScope',
                'Always trust runs future orca.yaml changes in {{repoName}} without asking.',
                { repoName: prompt.repoName }
              )}
            </Text>
          ) : null}

          {/* Rows sit straight on the sheet, as Paper's Sheet board draws its lists. */}
          <View className="overflow-hidden rounded-lg">
            {repoWideTrust ? (
              <>
                <TrustActionRow
                  icon={Check}
                  label={t('components.setupHookTrustDrawer.alwaysTrust', 'Always trust')}
                  primary
                  disabled={busy}
                  onPress={onAlwaysTrust}
                />
                <TrustActionSeparator />
              </>
            ) : null}
            {allowRunOnce || !repoWideTrust ? (
              <>
                <TrustActionRow
                  icon={Check}
                  label={
                    !repoWideTrust
                      ? t('components.setupHookTrustDrawer.runHooks', 'Run hooks')
                      : t('components.setupHookTrustDrawer.runOnce', 'Run once')
                  }
                  primary={!repoWideTrust}
                  disabled={busy}
                  onPress={onRunOnce}
                />
                <TrustActionSeparator />
              </>
            ) : null}
            <TrustActionRow
              label={t('components.setupHookTrustDrawer.dontRun', "Don't run")}
              disabled={busy}
              onPress={onDontRun}
            />
          </View>
        </View>
      ) : null}
    </BottomDrawer>
  )
}

// Paper ListRow's one-line row: fill-pressed on touch-down, dimmed to faint while disabled.
function TrustActionRow({
  icon,
  label,
  primary = false,
  disabled,
  onPress
}: {
  icon?: LucideIcon
  label: string
  primary?: boolean
  disabled: boolean
  onPress: () => void
}) {
  const colors = useUiColors()
  return (
    <Pressable disabled={disabled} onPress={onPress}>
      {({ pressed }) => (
        <MotionSurface
          className="min-h-11 flex-row items-center gap-3 px-4 py-3"
          style={pressFillStyle(pressed && !disabled, colors.fillPressed)}
        >
          {icon ? (
            <Icon
              icon={icon}
              size={20}
              color={disabled ? colors.faintForeground : colors.mutedForeground}
            />
          ) : null}
          <Text
            variant={primary ? 'headline' : 'body'}
            tone={disabled ? 'faint' : 'foreground'}
            className="flex-1"
          >
            {label}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}

// Inset to where an icon row's text starts (16 + 20 + 12), running to the trailing edge.
function TrustActionSeparator() {
  return <View className="ml-12 bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
}

function hookTrustCopy(
  t: Translate,
  prompt: OrcaHookTrustPrompt
): { title: string; description: string; scriptLabel: string } {
  const repoName = { repoName: prompt.repoName }
  const changed = prompt.versionOnly && prompt.previouslyApproved
  if (prompt.review === 'created-branch') {
    return {
      title: t(
        'components.setupHookTrustDrawer.branchDiffersTitle',
        "This workspace's branch has different setup commands"
      ),
      description: t(
        'components.setupHookTrustDrawer.branchDiffersDescription',
        "The workspace was created, but its setup didn't run: its branch's orca.yaml differs from what you approved. Run it in this workspace only if you trust this repository."
      ),
      scriptLabel: t('components.setupHookTrustDrawer.branchSetupLabel', "Branch's setup script")
    }
  }
  if (prompt.kind === 'archive') {
    return {
      title: changed
        ? t(
            'components.setupHookTrustDrawer.archiveScriptChangedTitle',
            "{{repoName}}'s archive script changed",
            repoName
          )
        : t(
            'components.setupHookTrustDrawer.runArchiveTitle',
            'Run archive script from {{repoName}}?',
            repoName
          ),
      description: archiveDescription(t, prompt.sharedFolder),
      scriptLabel: changed
        ? t('components.setupHookTrustDrawer.newArchiveScriptLabel', 'New archive script')
        : t('components.setupHookTrustDrawer.archiveScriptLabel', 'Archive script')
    }
  }
  return {
    title: changed
      ? t(
          'components.setupHookTrustDrawer.scriptChangedTitle',
          "{{repoName}}'s setup script changed",
          repoName
        )
      : t(
          'components.setupHookTrustDrawer.runSetupTitle',
          'Run setup from {{repoName}}?',
          repoName
        ),
    description: t(
      'components.setupHookTrustDrawer.description',
      "This repository's orca.yaml runs before the workspace starts. Only run it if you trust this repository."
    ),
    scriptLabel: changed
      ? t('components.setupHookTrustDrawer.newScriptLabel', 'New setup script')
      : t('components.setupHookTrustDrawer.scriptLabel', 'Setup script')
  }
}

function archiveDescription(t: Translate, sharedFolder: string | null | undefined): string {
  if (sharedFolder === undefined) {
    return t(
      'components.setupHookTrustDrawer.archiveDescription',
      "This repository's orca.yaml runs before the workspace is deleted. Only run it if you trust this repository."
    )
  }
  return sharedFolder === null
    ? t(
        'components.setupHookTrustDrawer.archiveSharedFolderUnnamedDescription',
        "Every workspace in this project shares one folder. This project's orca.yaml archive script runs there before the workspace is deleted. Only run it if you trust this project."
      )
    : t(
        'components.setupHookTrustDrawer.archiveSharedFolderDescription',
        "Every workspace in this project shares the folder {{folder}}. This project's orca.yaml archive script runs there before the workspace is deleted. Only run it if you trust this project.",
        { folder: sharedFolder }
      )
}
