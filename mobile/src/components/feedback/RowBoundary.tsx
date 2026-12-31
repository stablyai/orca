import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Text } from 'react-native'
import { reportContainedFault } from '../../diagnostics/contained-fault'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

type RowBoundaryProps = {
  /** What the row draws; the row is tried again when any of it changes. */
  of: readonly unknown[]
  /** Stands in the row's place. */
  fallback?: ReactNode
  children: ReactNode
}
type RowBoundaryState = { of: readonly unknown[]; faulted: boolean }

/** Keeps one row that cannot be drawn from taking its whole screen down. */
export class RowBoundary extends Component<RowBoundaryProps, RowBoundaryState> {
  override state: RowBoundaryState = { of: this.props.of, faulted: false }

  static getDerivedStateFromError(): Partial<RowBoundaryState> {
    return { faulted: true }
  }

  static getDerivedStateFromProps(
    { of }: RowBoundaryProps,
    state: RowBoundaryState
  ): RowBoundaryState | null {
    const same = of.length === state.of.length && of.every((item, at) => item === state.of[at])
    return same ? null : { of, faulted: false }
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    reportContainedFault(error, info.componentStack)
  }

  override render(): ReactNode {
    const { children, fallback = <UnreadableRow /> } = this.props
    return this.state.faulted ? fallback : children
  }
}

function UnreadableRow() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return <Text style={styles.line}>{t('components.rowBoundary.item', 'Can’t show this item')}</Text>
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md
  }
}))
