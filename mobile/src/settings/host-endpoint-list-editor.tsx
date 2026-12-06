import { useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ArrowDown, ArrowUp, X } from 'lucide-react-native'
import { spacing, typography, pressedStyle } from '../theme/mobile-theme'
import { TextField } from '../components/composer-input/TextField'
import { groupFieldStylesSheet } from '../components/composer-input/composer-input-styles'
import {
  HOST_ENDPOINT_KIND_PRIORITY,
  HOST_ENDPOINT_LIMIT,
  classifyHostEndpointKind,
  hostEndpoints,
  type HostEndpoint,
  type HostEndpointKind
} from '../host-catalog/host-endpoints'
import type { HostProfile } from '../host-catalog/host-profile'
import {
  displayHostEndpoint,
  endpointPort,
  endpointScheme,
  normalizeHostEndpoint
} from '../transport/hosts/host-endpoint'
import { resolveHostEndpointEdit } from '../transport/hosts/host-endpoint-edit'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { Translate } from '../i18n/mobile-i18n'
import { SettingsNote, SettingsSection } from './settings-screen-frame'

export type HostEndpointEditorState = {
  endpoints: HostEndpoint[]
  error?: string
  changed: boolean
}

type EndpointDraft = {
  id: number
  /** The saved address this field was opened with; its route suffix survives edits. */
  stored: string
  text: string
  kind: HostEndpointKind
  label?: string
}

type HostEndpointListEditorProps = {
  host: HostProfile
  onChange: (state: HostEndpointEditorState) => void
}

function sameEndpointAddresses(
  left: readonly HostEndpoint[],
  right: readonly HostEndpoint[]
): boolean {
  return (
    left.length === right.length &&
    left.every((endpoint, index) => endpoint.address === right[index]?.address)
  )
}

function endpointFieldLabel(kind: HostEndpointKind, index: number, t: Translate): string {
  const kindLabel =
    kind === 'lan'
      ? t('host.edit.endpointKindLan', 'LAN')
      : kind === 'tailscale'
        ? t('host.edit.endpointKindTailscale', 'Tailscale')
        : t('host.edit.endpointKindCustom', 'Other address')
  return index === 0 ? `${kindLabel} · ${t('host.edit.endpointPrimary', 'Primary')}` : kindLabel
}

/** Edits the ordered address list; index 0 is the primary endpoint. */
export function HostEndpointListEditor({
  host,
  onChange
}: HostEndpointListEditorProps): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const savedEndpoints = useMemo(() => hostEndpoints(host), [host])
  const [drafts, setDrafts] = useState<EndpointDraft[]>(() =>
    savedEndpoints.map((endpoint, index) => ({
      id: index,
      stored: endpoint.address,
      text: displayHostEndpoint(endpoint.address),
      kind: endpoint.kind,
      label: endpoint.label
    }))
  )
  const [newEndpoint, setNewEndpoint] = useState('')
  const atEndpointLimit = drafts.length >= HOST_ENDPOINT_LIMIT
  const [addError, setAddError] = useState<string | undefined>()
  const endpointIdRef = useRef(savedEndpoints.length)

  const resolutions = useMemo(
    () =>
      drafts.map((draft) => ({
        draft,
        edit: resolveHostEndpointEdit(draft.stored, draft.text, t)
      })),
    [drafts, t]
  )
  const invalidEndpoint = resolutions.find(({ edit }) => edit.kind === 'invalid')
  const nextEndpoints = useMemo(
    () =>
      resolutions.flatMap(({ draft, edit }): HostEndpoint[] => {
        if (edit.kind === 'invalid') {
          return []
        }
        if (edit.kind === 'unchanged') {
          return [
            {
              address: edit.endpoint,
              kind: draft.kind,
              ...(draft.label !== undefined ? { label: draft.label } : {})
            }
          ]
        }
        return [{ address: edit.endpoint, kind: classifyHostEndpointKind(edit.endpoint) }]
      }),
    [resolutions]
  )
  const duplicateEndpoint =
    nextEndpoints.length !== new Set(nextEndpoints.map((endpoint) => endpoint.address)).size
  const endpointsError =
    invalidEndpoint?.edit.kind === 'invalid'
      ? invalidEndpoint.edit.error
      : duplicateEndpoint
        ? t('host.edit.endpointDuplicate', 'That address is already listed.')
        : undefined
  const changed = !sameEndpointAddresses(nextEndpoints, savedEndpoints)
  const shownError = endpointsError ?? addError

  useEffect(() => {
    onChange({
      endpoints: nextEndpoints,
      ...(endpointsError !== undefined ? { error: endpointsError } : {}),
      changed
    })
  }, [changed, endpointsError, nextEndpoints, onChange])

  function updateEndpointText(index: number, text: string): void {
    setAddError(undefined)
    setDrafts((current) =>
      current.map((draft, draftIndex) => (draftIndex === index ? { ...draft, text } : draft))
    )
  }

  function moveEndpoint(index: number, delta: -1 | 1): void {
    setAddError(undefined)
    setDrafts((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) {
        return current
      }
      return current.map((draft, draftIndex) =>
        draftIndex === index ? current[target]! : draftIndex === target ? current[index]! : draft
      )
    })
  }

  function removeEndpoint(index: number): void {
    setAddError(undefined)
    setDrafts((current) =>
      current.length <= 1 ? current : current.filter((_, draftIndex) => draftIndex !== index)
    )
  }

  function handleAddEndpoint(): void {
    if (atEndpointLimit) {
      return
    }
    const primary = drafts[0]
    if (!primary) {
      return
    }
    const primaryEdit = resolveHostEndpointEdit(primary.stored, primary.text, t)
    const base = primaryEdit.kind === 'invalid' ? primary.stored : primaryEdit.endpoint
    const resolved = normalizeHostEndpoint(
      newEndpoint,
      { fallbackPort: endpointPort(base), fallbackScheme: endpointScheme(base) },
      t
    )
    if (!resolved.ok) {
      setAddError(resolved.error)
      return
    }
    if (nextEndpoints.some((endpoint) => endpoint.address === resolved.endpoint)) {
      setAddError(t('host.edit.endpointDuplicate', 'That address is already listed.'))
      return
    }
    const kind = classifyHostEndpointKind(resolved.endpoint)
    const id = endpointIdRef.current
    endpointIdRef.current += 1
    const draft: EndpointDraft = {
      id,
      stored: resolved.endpoint,
      text: displayHostEndpoint(resolved.endpoint),
      kind
    }
    const insertAt = drafts.findIndex(
      (endpoint, index) =>
        index > 0 && HOST_ENDPOINT_KIND_PRIORITY[endpoint.kind] > HOST_ENDPOINT_KIND_PRIORITY[kind]
    )
    setDrafts((current) => {
      const next = current.slice()
      next.splice(insertAt === -1 ? next.length : insertAt, 0, draft)
      return next
    })
    setNewEndpoint('')
    setAddError(undefined)
  }

  return (
    <SettingsSection
      title={t('host.edit.endpoints', 'Endpoints')}
      footer={
        <SettingsNote error={shownError !== undefined}>
          {shownError ??
            (atEndpointLimit
              ? t('host.edit.endpointLimit', 'You can save up to {{limit}} addresses.', {
                  limit: HOST_ENDPOINT_LIMIT
                })
              : t(
                  'host.edit.endpointsHint',
                  'Tried in this order. Move an address up to try it first.'
                ))}
        </SettingsNote>
      }
    >
      {drafts.map((draft, index) => (
        <TextField
          key={draft.id}
          label={endpointFieldLabel(draft.kind, index, t)}
          value={draft.text}
          onChangeText={(value) => updateEndpointText(index, value)}
          placeholder="192.168.1.10:6768"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          keyboardType="url"
          returnKeyType="done"
          trailing={
            <View style={styles.endpointActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('host.edit.moveEndpointUp', 'Move up')}
                disabled={index === 0}
                hitSlop={8}
                onPress={() => moveEndpoint(index, -1)}
                style={({ pressed }) => [styles.endpointAction, pressed && pressedStyle]}
              >
                <ArrowUp size={16} color={index === 0 ? colors.textMuted : colors.textSecondary} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('host.edit.moveEndpointDown', 'Move down')}
                disabled={index === drafts.length - 1}
                hitSlop={8}
                onPress={() => moveEndpoint(index, 1)}
                style={({ pressed }) => [styles.endpointAction, pressed && pressedStyle]}
              >
                <ArrowDown
                  size={16}
                  color={index === drafts.length - 1 ? colors.textMuted : colors.textSecondary}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('host.edit.removeEndpoint', 'Remove endpoint')}
                disabled={drafts.length <= 1}
                hitSlop={8}
                onPress={() => removeEndpoint(index)}
                style={({ pressed }) => [styles.endpointAction, pressed && pressedStyle]}
              >
                <X size={16} color={drafts.length <= 1 ? colors.textMuted : colors.textSecondary} />
              </Pressable>
            </View>
          }
          style={groupFieldStyles.line}
        />
      ))}
      <TextField
        key="add-endpoint"
        label={t('host.edit.addEndpoint', 'Add endpoint')}
        value={newEndpoint}
        onChangeText={(value) => {
          setNewEndpoint(value)
          setAddError(undefined)
        }}
        placeholder="100.64.0.2:6768"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        keyboardType="url"
        returnKeyType="done"
        onSubmitEditing={handleAddEndpoint}
        trailing={
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('host.edit.addEndpointAction', 'Add')}
            disabled={atEndpointLimit || newEndpoint.trim().length === 0}
            hitSlop={8}
            onPress={handleAddEndpoint}
            style={({ pressed }) => [styles.endpointAction, pressed && pressedStyle]}
          >
            <Text
              style={[
                styles.addEndpointText,
                (atEndpointLimit || newEndpoint.trim().length === 0) &&
                  styles.addEndpointTextDisabled
              ]}
            >
              {t('host.edit.addEndpointAction', 'Add')}
            </Text>
          </Pressable>
        }
        style={groupFieldStyles.line}
      />
    </SettingsSection>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  endpointActions: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: spacing.xs
  },
  endpointAction: {
    padding: spacing.xs
  },
  addEndpointText: {
    color: colors.accentBlue,
    fontSize: typography.bodySize,
    fontWeight: '500',
    paddingHorizontal: spacing.xs
  },
  addEndpointTextDisabled: {
    color: colors.textMuted
  }
}))
