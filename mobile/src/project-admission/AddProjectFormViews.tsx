// Clone from URL and New repository as views of the owning drawer: New bot's shape (Cancel · title · commit),
// one group of fields, one line for the result.
import { Fragment, useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { TextField } from '../components/composer-input/TextField'
import { groupFieldStylesSheet } from '../components/composer-input/composer-input-styles'
import { IndeterminateProgressBar } from '../components/feedback/IndeterminateProgressBar'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { hostHomeRelativePath } from '../host-folders/host-folder-paths'
import { joinHostBrowsePath } from '../../../src/shared/file-access/host-browse-paths'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { isGitAccessFailure } from '../../../src/shared/git/remotes/git-access-failure'
import type { AddProjectFlow } from './use-add-project-flow'

function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Seconds since `startedAt`; the view is mounted only while it shows, so it ticks only then. */
function useElapsed(startedAt: number | null): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (startedAt === null) {
      return
    }
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [startedAt])
  return startedAt === null ? '' : elapsedLabel(now - startedAt)
}

/** "GitHub" for github.com, as people name it; the server's own name otherwise. */
function gitServiceName(url: string): string {
  const host =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url)?.[1] ?? /@([^:/]+):/.exec(url)?.[1]
  if (!host || host === 'github.com') {
    return 'GitHub'
  }
  return host === 'gitlab.com' ? 'GitLab' : host
}

export function CloneRepositoryView<Tag>(props: { flow: AddProjectFlow<Tag>; subtitle: string }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const fieldStyles = useThemedStyles(groupFieldStylesSheet)
  const { flow } = props
  const form = flow.cloneForm
  const { job, check } = form
  const home = flow.hostPlaces?.home ?? null
  const shown = (path: string) => hostHomeRelativePath(path, home)
  const elapsed = useElapsed(job.status === 'cloning' ? job.startedAt : null)
  const free = check?.status === 'checked' && check.check.status === 'free'
  // Where the clone lands, spelled as the computer spells paths.
  const clonePath =
    form.into && check?.status === 'checked' && flow.hostPlaces
      ? joinHostBrowsePath(form.into, check.check.folderName, flow.hostPlaces.pathFlavor)
      : null
  const renderCancel = (target: NonNullable<typeof form.cancellation>, subtitle?: string) => (
    <Fragment key={target.operationId}>
      <ListGroup style={styles.cancelGroup}>
        <ListRow
          title={t('projectAdmission.cancelClone', 'Cancel clone')}
          subtitle={subtitle}
          busy={target.cancelling}
          accessory={
            target.cancelling ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : undefined
          }
          onPress={() => void form.cancel(target)}
        />
      </ListGroup>
      {target.unconfirmed ? (
        <Text style={[styles.caption, styles.unconfirmedCaption]} accessibilityLiveRegion="polite">
          {t(
            'projectAdmission.cancelCloneUnconfirmed',
            'Could not confirm cancellation. The clone may still be running.'
          )}
        </Text>
      ) : null}
    </Fragment>
  )
  const recovered = form.lost
    .filter((target) => target !== form.cancellation)
    .map((target) => {
      const path = flow.hostPlaces
        ? shown(joinHostBrowsePath(target.destination, target.name, flow.hostPlaces.pathFlavor))
        : target.name
      return renderCancel(target, path)
    })
  if (job.status === 'cloning' || job.status === 'lost') {
    const cancelControls =
      form.cancellation || recovered.length > 0 ? (
        <>
          {form.cancellation
            ? renderCancel(form.cancellation, recovered.length ? job.name : undefined)
            : null}
          {recovered}
        </>
      ) : null
    return (
      <>
        <SheetHeader
          title={
            job.status === 'cloning'
              ? t('projectAdmission.cloningName', 'Cloning {{name}}', { name: job.name })
              : t('projectAdmission.cloneRepository', 'Clone repository')
          }
          subtitle={props.subtitle}
          // Back leaves the clone running; only Cancel clone stops it.
          onBack={{ label: t('common.back', 'Back'), onPress: () => flow.back('clone') }}
        />
        {job.status === 'cloning' ? (
          <View style={styles.progress}>
            <IndeterminateProgressBar
              accessibilityLabel={t('projectAdmission.cloningName', 'Cloning {{name}}', {
                name: job.name
              })}
            />
            <Text style={styles.caption}>
              {t('projectAdmission.cloningElapsed', 'Cloning… {{elapsed}}', { elapsed })}
            </Text>
            {cancelControls}
          </View>
        ) : (
          <MobileStateView
            icon={CircleAlert}
            title={t('projectAdmission.cloneLost', 'Lost touch with {{host}}', {
              host: flow.host?.label ?? ''
            })}
            message={t(
              'projectAdmission.cloneLostMessage',
              'It may still be cloning {{name}} there. It shows in your projects when it’s done.',
              { name: job.name }
            )}
            action={{ label: t('common.close', 'Close'), onPress: flow.exit }}
          >
            {cancelControls}
          </MobileStateView>
        )}
      </>
    )
  }
  const failed = job.status === 'failed' ? job : null
  return (
    <>
      <SheetHeader
        title={t('projectAdmission.cloneRepository', 'Clone repository')}
        subtitle={props.subtitle}
        onBack={{ label: t('common.back', 'Back'), onPress: () => flow.back('clone') }}
        trailing={{
          label: t('projectAdmission.clone', 'Clone'),
          // After a failure the same clone runs again; an edit first makes it a new one.
          onPress: () => void (failed ? form.retry() : form.clone()),
          disabled: !failed && !free
        }}
      />
      <ListGroup style={fieldStyles.underHeader}>
        <TextField
          key="url"
          value={form.url}
          onChangeText={form.setUrl}
          placeholder="https://github.com/owner/repo"
          accessibilityLabel={t('projectAdmission.repositoryUrl', 'Repository URL')}
          monospace
          autoFocus={form.url === ''}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="done"
          maxLength={4096}
          style={fieldStyles.line}
        />
      </ListGroup>
      <ListGroup style={styles.group}>
        <TextField
          key="name"
          label={t('projectAdmission.name', 'Name')}
          value={form.name}
          onChangeText={form.setName}
          placeholder={check?.status === 'checked' ? check.check.folderName : (failed?.name ?? '')}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={255}
          style={fieldStyles.line}
        />
        <ListRow
          key="into"
          title={t('projectAdmission.into', 'Into')}
          value={form.into ? shown(form.into) : undefined}
          navigates={check?.status !== 'checking'}
          accessory={
            check?.status === 'checking' ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : undefined
          }
          disabled={!form.into}
          onPress={() => flow.go('cloneInto')}
        />
      </ListGroup>
      {recovered}
      {failed ? (
        <>
          <SettingsNote error>
            {isGitAccessFailure(failed.error)
              ? t(
                  'projectAdmission.cloneAccessFailed',
                  'Couldn’t find this repository, or it’s private. Sign in to {{service}} on {{host}} and retry.',
                  {
                    service: gitServiceName(failed.retry.target.url),
                    host: failed.retry.host.label
                  }
                )
              : t('projectAdmission.cloneFailedLine', 'Couldn’t clone {{name}}.', {
                  name: failed.name
                })}
          </SettingsNote>
          {/* Git's own words, for whoever needs the detail. */}
          <Text style={styles.gitText} selectable>
            {failed.error}
          </Text>
        </>
      ) : flow.placesError ? (
        <SettingsNote error>{flow.placesError}</SettingsNote>
      ) : check?.status === 'error' ? (
        <SettingsNote error>{check.error}</SettingsNote>
      ) : check?.status === 'checked' && check.check.status === 'taken' && clonePath ? (
        <SettingsNote error>
          {t('projectAdmission.cloneTargetTaken', '{{path}} already exists. Change the name.', {
            path: shown(clonePath)
          })}
        </SettingsNote>
      ) : clonePath ? (
        <SettingsNote>
          {t('projectAdmission.clonesTo', 'Clones to {{path}}', { path: shown(clonePath) })}
        </SettingsNote>
      ) : null}
    </>
  )
}

export function NewRepositoryView<Tag>(props: { flow: AddProjectFlow<Tag>; subtitle: string }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const fieldStyles = useThemedStyles(groupFieldStylesSheet)
  const { flow } = props
  const form = flow.createForm
  const home = flow.hostPlaces?.home ?? null
  const ready = form.name.trim() !== '' && form.parent !== null
  const createPath =
    form.parent && form.name.trim() && flow.hostPlaces
      ? joinHostBrowsePath(form.parent, form.name.trim(), flow.hostPlaces.pathFlavor)
      : null
  return (
    <>
      <SheetHeader
        title={t('projectAdmission.newRepository', 'New repository')}
        subtitle={props.subtitle}
        // A create on its way can't be left half-told; the drawer can't be swiped away then either.
        onBack={{
          label: t('common.back', 'Back'),
          onPress: () => flow.back('create'),
          disabled: form.creating
        }}
        trailing={{
          label: t('projectAdmission.create', 'Create'),
          onPress: () => void form.create(),
          disabled: !ready,
          busy: form.creating
        }}
      />
      <ListGroup style={fieldStyles.underHeader}>
        <TextField
          key="name"
          value={form.name}
          onChangeText={form.setName}
          placeholder={t('projectAdmission.name', 'Name')}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={255}
          returnKeyType="done"
          onSubmitEditing={() => void form.create()}
          style={fieldStyles.line}
        />
      </ListGroup>
      <ListGroup style={styles.group}>
        <ListRow
          key="in"
          title={t('projectAdmission.in', 'In')}
          value={form.parent ? hostHomeRelativePath(form.parent, home) : undefined}
          navigates
          disabled={!form.parent || form.creating}
          onPress={() => flow.go('createIn')}
        />
      </ListGroup>
      {flow.placesError ? (
        <SettingsNote error>{flow.placesError}</SettingsNote>
      ) : form.error ? (
        <SettingsNote error>{form.error}</SettingsNote>
      ) : createPath ? (
        <SettingsNote>
          {t('projectAdmission.createsWithGit', 'Creates {{path}} with Git.', {
            path: hostHomeRelativePath(createPath, home)
          })}
        </SettingsNote>
      ) : null}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  group: { marginTop: spacing.lg },
  // New workspace's loading drawer: a 96 pt body with the bar and its caption centred.
  progress: { minHeight: 96, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  cancelGroup: { alignSelf: 'stretch', marginTop: spacing.xs },
  unconfirmedCaption: { textAlign: 'center' },
  caption: {
    fontSize: typography.metaSize,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums']
  },
  gitText: {
    fontSize: typography.metaSize,
    lineHeight: 16,
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs
  }
}))
