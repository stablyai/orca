import { useEffect, useState } from 'react'
import { Text, View } from 'react-native'
import { Play, ShieldCheck, X } from 'lucide-react-native'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../list/ListGroup'
import { SheetHeader } from '../nav-bar/SheetHeader'
import { BottomDrawer } from '../bottom-drawer/BottomDrawer'
import { ReadFirst } from '../bottom-drawer/ReadFirst'

export type OrcaHookTrustPrompt = {
  kind: 'setup' | 'archive'
  repoId: string
  repoName: string
  /** The one being deleted: several deletes can ask about the same script in turn. */
  workspace?: { id: string; name: string }
  scriptContent: string
  contentHash: string
  previouslyApproved: boolean
  /** Same-id repos on several hosts: approvals stay per version and Always trust can't cover them. */
  versionOnly: boolean
  /** It differs from the version this delete was approved with. */
  changed?: boolean
  /** A folder owner's archive runs in the folder every workspace shares; null when the host can't name it. */
  sharedFolder?: string | null
  /** The workspace exists but its create skipped this branch's setup, which differs from what was approved. */
  review?: 'created-branch'
}

type Props = {
  visible: boolean
  prompt: OrcaHookTrustPrompt | null
  busy?: boolean
  /** For a caller that can't cancel its work: closing waits until that ends. */
  holdWhileBusy?: boolean
  allowAlwaysTrust?: boolean
  // Automations run unattended, so a one-time approval can't cover them.
  allowRunOnce?: boolean
  zIndex?: number
  onRunOnce: () => void
  onAlwaysTrust: () => void
  onDontRun: () => void
  onClose: () => void
  /** True as soon as a close starts, before its animation. */
  onDismissChange?: (dismissing: boolean) => void
}

// Prompt before untrusted repo-owned orca.yaml setup or archive runs; caller retains async persistence and the action.
export function OrcaHookTrustDrawer({
  visible,
  prompt,
  busy = false,
  holdWhileBusy = false,
  allowAlwaysTrust = true,
  allowRunOnce = true,
  zIndex,
  onRunOnce,
  onAlwaysTrust,
  onDontRun,
  onClose,
  onDismissChange
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const copy = prompt ? hookTrustCopy(t, prompt) : null
  const workspace = prompt?.workspace
  const questionKey = `${workspace?.id ?? ''}:${prompt?.contentHash}`
  // Repo-wide trust is ignored for a repo id on several hosts, so only per-version approval is offered.
  const versionTrust =
    allowAlwaysTrust && prompt?.kind === 'setup' && prompt.versionOnly && allowRunOnce
  const repoWideTrust = allowAlwaysTrust && prompt?.versionOnly !== true
  return (
    <BottomDrawer
      visible={visible && prompt != null}
      onClose={onClose}
      onDismissChange={onDismissChange}
      dismissible={!(busy && holdWhileBusy)}
      zIndex={zIndex}
      // A new question is read from its top, not from where the last one was scrolled to.
      scrollResetKey={prompt && questionKey}
    >
      {prompt && copy ? (
        <View>
          {visible && (prompt.changed || workspace) ? (
            <SheetAnnouncement
              key={questionKey}
              title={workspace ? `${copy.title}\n${workspace.name}` : copy.title}
            />
          ) : null}
          <SheetHeader title={copy.title} subtitle={workspace?.name} onClose={onClose} />
          <Text style={styles.subtitle}>{copy.description}</Text>

          <View style={styles.trustScriptBox}>
            <Text style={styles.trustScriptLabel}>{copy.scriptLabel}</Text>
            <Text style={styles.trustScriptText}>{prompt.scriptContent}</Text>
          </View>

          {repoWideTrust ? (
            <Text style={styles.trustScope}>
              {t(
                'components.setupHookTrustDrawer.alwaysTrustScope',
                'Always trust runs future orca.yaml changes in {{repoName}} without asking.',
                { repoName: prompt.repoName }
              )}
            </Text>
          ) : null}

          {/* Keyed by workspace and script: one that changed under the finger is a new question. */}
          <ReadFirst key={`answers:${questionKey}`}>
            <ListGroup separatorInset={LIST_LEADING_INSET}>
              {repoWideTrust || versionTrust ? (
                <ListRow
                  key="always"
                  title={
                    versionTrust
                      ? t('components.setupHookTrustDrawer.trustVersion', 'Trust this version')
                      : t('components.setupHookTrustDrawer.alwaysTrust', 'Always trust')
                  }
                  leading={<ShieldCheck size={22} color={colors.textPrimary} strokeWidth={1.8} />}
                  disabled={busy}
                  onPress={onAlwaysTrust}
                />
              ) : null}
              {allowRunOnce || !repoWideTrust ? (
                <ListRow
                  key="run"
                  title={
                    !allowRunOnce && prompt?.versionOnly
                      ? t(
                          'components.setupHookTrustDrawer.trustAutomationVersion',
                          'Trust this version for this automation'
                        )
                      : !repoWideTrust && !versionTrust
                        ? t('components.setupHookTrustDrawer.runHooks', 'Run hooks')
                        : t('components.setupHookTrustDrawer.runOnce', 'Run once')
                  }
                  leading={<Play size={22} color={colors.textPrimary} strokeWidth={1.8} />}
                  disabled={busy}
                  onPress={onRunOnce}
                />
              ) : null}
              <ListRow
                key="skip"
                title={t('components.setupHookTrustDrawer.dontRun', "Don't run")}
                leading={<X size={22} color={colors.textPrimary} strokeWidth={1.8} />}
                disabled={busy}
                onPress={onDontRun}
              />
            </ListGroup>
          </ReadFirst>
        </View>
      ) : null}
    </BottomDrawer>
  )
}

// The live region is for shells that can't speak. Keyed by the question, so the same title is heard again.
export function SheetAnnouncement({ title }: { title: string }) {
  const announce = useAccessibilityAnnouncer()
  const [unspoken, setUnspoken] = useState('')
  useEffect(() => {
    void announce(title).then((spoken) => setUnspoken(spoken ? '' : title))
  }, [announce, title])
  return (
    <View
      style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 }}
      accessibilityLiveRegion="polite"
    >
      <Text>{unspoken}</Text>
    </View>
  )
}

function hookTrustCopy(
  t: Translate,
  prompt: OrcaHookTrustPrompt
): { title: string; description: string; scriptLabel: string } {
  const repoName = { repoName: prompt.repoName }
  const changed = prompt.changed || (prompt.versionOnly && prompt.previouslyApproved)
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

const stylesSheet = themedStyleSheet((colors) => ({
  subtitle: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.lg
  },
  trustScriptBox: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.group,
    padding: spacing.lg,
    marginBottom: spacing.lg
  },
  trustScriptLabel: {
    ...type.footnote,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.sm
  },
  trustScriptText: { ...type.codeDense, color: colors.textPrimary },
  trustScope: {
    ...type.footnote,
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md
  }
}))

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
