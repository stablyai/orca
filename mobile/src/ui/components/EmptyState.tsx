import type { IconSvgObject } from '@hugeicons/core-free-icons/types'
import { View } from 'react-native'
import { Icon } from '../icons/Icon'
import { space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Button } from './Button'
import { Text } from './Text'
import { TextAction } from './TextAction'

type EmptyStateAction = { label: string; onPress: () => void }

const sheet = uiStyleSheet(() => ({
  root: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space[8]
  },
  copy: { alignItems: 'center', gap: space[1], paddingTop: space[3] },
  centered: { textAlign: 'center' },
  actions: { alignItems: 'center', gap: space[3], paddingTop: space[6] }
}))

export type EmptyStateProps = {
  // A 32 icon; empty states are the only place icons draw at 32.
  icon: IconSvgObject
  title: string
  message: string
  // At most one primary button; leave it out for search results and cleared states.
  action?: EmptyStateAction
  // A text link under the button, or alone.
  link?: EmptyStateAction
}

// Fills and centres in the content area it is given.
export function EmptyState({
  icon,
  title,
  message,
  action,
  link
}: EmptyStateProps): React.JSX.Element {
  const styles = useUiStyles(sheet)
  return (
    <View style={styles.root}>
      <Icon icon={icon} size={32} tone="secondary" />
      <View style={styles.copy}>
        <Text variant="title" role="heading" aria-level={2} style={styles.centered}>
          {title}
        </Text>
        <Text variant="subhead" tone="mutedForeground" style={styles.centered}>
          {message}
        </Text>
      </View>
      {action || link ? (
        <View style={styles.actions}>
          {action ? (
            <Button variant="primary" label={action.label} onPress={action.onPress} />
          ) : null}
          {link ? (
            <TextAction
              label={link.label}
              onPress={link.onPress}
              tone="brandText"
              weight="regular"
            />
          ) : null}
        </View>
      ) : null}
    </View>
  )
}
