import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Check } from 'lucide-react-native'
import { feedback, radii, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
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
          <View style={styles.trustHeader}>
            <Text style={styles.title}>{copy.title}</Text>
            {workspace ? <Text style={styles.subtitle}>{workspace.name}</Text> : null}
            <Text style={styles.subtitle}>{copy.description}</Text>
          </View>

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
          <ReadFirst
            key={`answers:${questionKey}`}
            style={[styles.trustActionGroup, busy && styles.trustActionsBusy]}
          >
            {repoWideTrust ? (
              <>
                <Pressable
                  style={({ pressed }) => [
                    styles.trustActionRow,
                    pressed && { backgroundColor: colors.translucentFill }
                  ]}
                  disabled={busy}
                  onPress={onAlwaysTrust}
                  accessibilityRole="button"
                >
                  <Check size={16} color={colors.textPrimary} />
                  <Text style={[styles.trustActionText, styles.trustPrimaryActionText]}>
                    {t('components.setupHookTrustDrawer.alwaysTrust', 'Always trust')}
                  </Text>
                </Pressable>
                <View style={styles.trustActionSeparator} />
              </>
            ) : null}
            {allowRunOnce || !repoWideTrust ? (
              <>
                <Pressable
                  style={({ pressed }) => [
                    styles.trustActionRow,
                    pressed && { backgroundColor: colors.translucentFill }
                  ]}
                  disabled={busy}
                  onPress={onRunOnce}
                  accessibilityRole="button"
                >
                  <Check size={16} color={colors.textPrimary} />
                  <Text
                    style={[
                      styles.trustActionText,
                      !repoWideTrust && styles.trustPrimaryActionText
                    ]}
                  >
                    {!repoWideTrust
                      ? t('components.setupHookTrustDrawer.runHooks', 'Run hooks')
                      : t('components.setupHookTrustDrawer.runOnce', 'Run once')}
                  </Text>
                </Pressable>
                <View style={styles.trustActionSeparator} />
              </>
            ) : null}
            <Pressable
              style={({ pressed }) => [
                styles.trustActionRow,
                pressed && { backgroundColor: colors.translucentFill }
              ]}
              disabled={busy}
              onPress={onDontRun}
              accessibilityRole="button"
            >
              <Text style={styles.trustActionText}>
                {t('components.setupHookTrustDrawer.dontRun', "Don't run")}
              </Text>
            </Pressable>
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
  title: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary
  },
  subtitle: {
    fontSize: 13,
    color: colors.textMuted,
    marginTop: 2
  },
  trustHeader: {
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.md
  },
  trustActionsBusy: {
    opacity: feedback.disabledOpacity
  },
  trustScriptBox: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    padding: spacing.md,
    marginBottom: spacing.md
  },
  trustScriptLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.sm
  },
  trustScriptText: {
    fontSize: 13,
    fontFamily: typography.monoFamily,
    color: colors.textPrimary
  },
  trustScope: {
    fontSize: 13,
    color: colors.textMuted,
    paddingHorizontal: spacing.xs,
    marginBottom: spacing.md
  },
  trustActionGroup: {
    backgroundColor: colors.sheetGroup,
    borderRadius: radii.surface,
    overflow: 'hidden'
  },
  trustActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md
  },
  trustActionText: {
    flex: 1,
    fontSize: typography.bodySize,
    color: colors.textPrimary,
    fontWeight: '500'
  },
  trustPrimaryActionText: {
    fontWeight: '600'
  },
  trustActionSeparator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.borderSubtle,
    marginHorizontal: spacing.md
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
