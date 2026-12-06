import { useRef } from 'react'
import { StyleSheet, type ScrollViewInstance } from 'react-native'
import type { ConnectionLogEntry } from '../../diagnostics/connection/connection-log-types'
import { Text } from '../../ui/components/Text'
import { cn, ScrollView, View } from '../../ui/primitives'

type Props = {
  entries: ConnectionLogEntry[]
  // Label log scope before first entry (Pairing vs Reconnect).
  title?: string
  fillAvailableHeight?: boolean
}

function levelTextClass(level: ConnectionLogEntry['level']): string {
  switch (level) {
    case 'info':
      return 'text-muted-foreground'
    case 'success':
      return 'text-success-text'
    case 'warn':
      return 'text-warning-text'
    case 'error':
      return 'text-danger-text'
  }
}

const LEVEL_GLYPH: Record<ConnectionLogEntry['level'], string> = {
  info: '•',
  success: '✓',
  warn: '!',
  error: '✕'
}

function formatTime(ts: number, baseTs: number): string {
  // Elapsed seconds expose connection stalls better than wall-clock time.
  const elapsed = Math.max(0, ts - baseTs) / 1000
  if (elapsed < 10) {
    return `+${elapsed.toFixed(2)}s`
  }
  if (elapsed < 100) {
    return `+${elapsed.toFixed(1)}s`
  }
  return `+${Math.round(elapsed)}s`
}

export function ConnectionLog({ entries, title, fillAvailableHeight = false }: Props) {
  const scrollRef = useRef<ScrollViewInstance | null>(null)

  if (entries.length === 0) {
    return null
  }
  const baseTs = entries[0]!.ts
  const keyOccurrences = new Map<string, number>()

  return (
    <View
      className={cn(
        'w-full rounded-lg border-separator bg-card px-3 py-2',
        fillAvailableHeight ? 'flex-1' : 'max-h-60'
      )}
      style={{ borderWidth: StyleSheet.hairlineWidth }}
    >
      {title && (
        <Text variant="footnote" tone="muted" className="mb-1">
          {title}
        </Text>
      )}
      <ScrollView
        ref={scrollRef}
        className={fillAvailableHeight ? 'flex-1' : 'max-h-50'}
        contentContainerClassName="gap-2"
        showsVerticalScrollIndicator={false}
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
      >
        {entries.map((entry) => {
          const occurrence = keyOccurrences.get(entry.id) ?? 0
          keyOccurrences.set(entry.id, occurrence + 1)
          const renderKey = occurrence === 0 ? entry.id : `${entry.id}:${occurrence}`
          const levelClass = levelTextClass(entry.level)
          return (
            <View key={renderKey} className="flex-row items-start gap-2">
              <Text variant="mono" tone="muted" className="w-14">
                {formatTime(entry.ts, baseTs)}
              </Text>
              <Text variant="mono" tone="inherit" className={cn('w-3 text-center', levelClass)}>
                {LEVEL_GLYPH[entry.level]}
              </Text>
              <View className="flex-1">
                <Text variant="mono" tone="inherit" className={levelClass}>
                  {entry.message}
                  {entry.repeatCount ? ` ×${entry.repeatCount}` : ''}
                </Text>
                {entry.detail && (
                  <Text variant="mono" tone="muted" numberOfLines={2}>
                    {entry.detail}
                  </Text>
                )}
              </View>
            </View>
          )
        })}
      </ScrollView>
    </View>
  )
}
