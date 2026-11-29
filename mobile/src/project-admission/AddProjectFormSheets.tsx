// Clone from URL and New repository: New bot's shape (Cancel · title · commit), one group of fields, one line for the result.
import { useEffect, useState } from 'react'
import { ActivityIndicator, Text, View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { TextField } from '../components/composer-input/TextField'
import { groupFieldStylesSheet } from '../components/composer-input/composer-input-styles'
import { IndeterminateProgressBar } from '../components/feedback/IndeterminateProgressBar'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { hostHomeRelativePath } from '../host-folders/host-folder-paths'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { SettingsNote } from '../settings/settings-screen-frame'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { AddProjectFlow } from './use-add-project-flow'

function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/** Seconds since `startedAt`, ticking only while shown. */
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

export function CloneRepositorySheet<Tag>(props: {
  visible: boolean
  flow: AddProjectFlow<Tag>
  subtitle: string
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const fieldStyles = useThemedStyles(groupFieldStylesSheet)
  const { flow } = props
  const form = flow.cloneForm
  const { job, check } = form
  const home = flow.hostPlaces?.home ?? null
  const shown = (path: string) => hostHomeRelativePath(path, home)
  const elapsed = useElapsed(props.visible && job.status === 'cloning' ? job.startedAt : null)
  const free = check?.status === 'checked' && check.check.status === 'free'
  const header =
    job.status === 'cloning' ? (
      <SheetHeader
        title={t('projectAdmission.cloningName', 'Cloning {{name}}', { name: job.name })}
        subtitle={props.subtitle}
        // No host stops a clone: leaving keeps it running, and New workspace picks it when it lands.
        leading={{ label: t('common.close', 'Close'), onPress: flow.exit }}
      />
    ) : (
      <SheetHeader
        title={t('projectAdmission.cloneRepository', 'Clone repository')}
        subtitle={props.subtitle}
        leading={
          job.status === 'lost'
            ? { label: t('common.close', 'Close'), onPress: flow.exit }
            : { label: t('common.cancel', 'Cancel'), onPress: () => flow.back('clone') }
        }
        {...(job.status === 'idle'
          ? {
              trailing: {
                label: t('projectAdmission.clone', 'Clone'),
                onPress: () => void form.clone(),
                disabled: !free
              }
            }
          : {})}
      />
    )
  return (
    <BottomDrawer
      visible={props.visible}
      onClose={() => (job.status === 'idle' ? flow.back('clone') : flow.exit())}
    >
      {header}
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
        </View>
      ) : job.status === 'lost' ? (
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
        />
      ) : job.status === 'failed' ? (
        <MobileStateView
          icon={CircleAlert}
          title={t('projectAdmission.cloneFailed', 'Couldn’t clone {{name}}', { name: job.name })}
          message={job.error.split('\n')[0]}
          details={job.error.includes('\n') ? job.error : null}
          secondaryAction={{
            label: t('projectAdmission.editUrl', 'Edit URL'),
            onPress: form.editUrl
          }}
          action={{ label: t('common.retry', 'Retry'), onPress: () => void form.retry() }}
        />
      ) : (
        <>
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
              placeholder={check?.status === 'checked' ? check.check.folderName : ''}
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
          {flow.placesError ? (
            <SettingsNote error>{flow.placesError}</SettingsNote>
          ) : check?.status === 'error' ? (
            <SettingsNote error>{check.error}</SettingsNote>
          ) : check?.status === 'checked' && check.check.status === 'taken' && form.path ? (
            <SettingsNote error>
              {t('projectAdmission.cloneTargetTaken', '{{path}} already exists. Change the name.', {
                path: shown(form.path)
              })}
            </SettingsNote>
          ) : form.path ? (
            <SettingsNote>
              {t('projectAdmission.clonesTo', 'Clones to {{path}}', { path: shown(form.path) })}
            </SettingsNote>
          ) : null}
        </>
      )}
    </BottomDrawer>
  )
}

export function NewRepositorySheet<Tag>(props: {
  visible: boolean
  flow: AddProjectFlow<Tag>
  subtitle: string
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const fieldStyles = useThemedStyles(groupFieldStylesSheet)
  const { flow } = props
  const form = flow.createForm
  const home = flow.hostPlaces?.home ?? null
  const ready = form.name.trim() !== '' && form.parent !== null
  return (
    <BottomDrawer
      visible={props.visible}
      dismissible={!form.creating}
      onClose={() => flow.back('create')}
    >
      <SheetHeader
        title={t('projectAdmission.newRepository', 'New repository')}
        subtitle={props.subtitle}
        leading={{
          label: t('common.cancel', 'Cancel'),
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
      ) : form.path ? (
        <SettingsNote>
          {t('projectAdmission.createsWithGit', 'Creates {{path}} with Git.', {
            path: hostHomeRelativePath(form.path, home)
          })}
        </SettingsNote>
      ) : null}
    </BottomDrawer>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  group: { marginTop: spacing.lg },
  progress: { alignItems: 'center', gap: spacing.md, paddingVertical: spacing.xl },
  caption: { fontSize: 13, color: colors.textSecondary }
}))
