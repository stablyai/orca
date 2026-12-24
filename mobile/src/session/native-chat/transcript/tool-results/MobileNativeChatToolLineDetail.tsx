import { useContext, useMemo } from 'react'
import { Text, View } from 'react-native'
import {
  diffFromText,
  diffFromToolCall,
  type NativeChatDiffLine
} from '../../../../../../src/shared/native-chat/tools/native-chat-diff'
import type { NativeChatWebSearchResult } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-identity'
import type {
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileSyntaxSegments } from '../../../../components/code-presentation/MobileSyntaxSegments'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { INLINE_TEXT_SELECTION } from '../../../../platform/text-selection/inline-text-selection'
import { highlightMobileCode } from '../../../../files/session-documents/mobile-file-syntax'
import {
  codemodeArgsPreview,
  codemodeMetadataOf,
  codemodeScriptText,
  isNativeChatCodemodeToolName,
  type NativeChatCodemodeNestedCall
} from '../../../../../../src/shared/native-chat/tools/native-chat-codemode'
import { formatToolDuration } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-identity'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileNativeChatOpenedDetail } from '../../visual/mobile-native-chat-opened-detail'
import { MobileNativeChatToolOutput } from '../message-content/MobileNativeChatFullContent'
import { MobileNativeChatOwnedScrollView } from '../viewport/MobileNativeChatOwnedScrollView'
import { toolStylesSheet, toolType } from './mobile-native-chat-tool-styles'
import type { MobileNativeChatFullToolOutput } from './use-mobile-native-chat-full-tool-output'
import { codemodeStyleSheet } from './mobile-native-chat-codemode-styles'

function SearchResults({
  results,
  fontScale
}: {
  results: NativeChatWebSearchResult[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const type = toolType(fontScale).meta
  const openLink = useContext(MarkdownLinkHandlerContext)
  return (
    <View style={[styles.codeBox, styles.searchResults]}>
      {results.map((hit) => (
        <Text
          key={hit.url}
          style={[styles.codeText, styles.searchHit, type]}
          numberOfLines={1}
          onPress={() => openLink(hit.url)}
          accessibilityRole="link"
        >
          {hit.title}
          {hit.title !== hit.url ? <Text style={styles.searchUrl}>{`  ${hit.url}`}</Text> : null}
        </Text>
      ))}
    </View>
  )
}

function DiffView({ lines, fontScale }: { lines: NativeChatDiffLine[]; fontScale: number }) {
  const styles = useThemedStyles(toolStylesSheet)
  const type = toolType(fontScale).code
  return (
    <View style={styles.codeBox}>
      {lines.map((line, index) => (
        <Text
          key={index}
          style={[
            styles.codeText,
            type,
            line.kind === 'add' && styles.diffAdd,
            line.kind === 'del' && styles.diffDel,
            line.kind === 'meta' && styles.diffMeta
          ]}
        >
          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
          {line.text}
        </Text>
      ))}
    </View>
  )
}

function codemodeStatusGlyph(status: string): string {
  if (status === 'running') {
    return '…'
  }
  if (status === 'ok') {
    return '✓'
  }
  if (status === 'error') {
    return '✗'
  }
  if (status === 'cancelled' || status === 'unfinished') {
    return '⊘'
  }
  return '·'
}

function CodemodeCalls({
  calls,
  fontScale
}: {
  calls: readonly NativeChatCodemodeNestedCall[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(codemodeStyleSheet)
  const toolStyles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const type = toolType(fontScale).meta
  return (
    <View style={styles.calls}>
      {calls.map((call, index) => {
        const args = codemodeArgsPreview(call.args, 120)
        const duration = formatToolDuration(call.durationMs, t)
        const failed = call.status === 'error'
        return (
          <View key={`${call.id ?? call.name}:${index}`} style={styles.callRow}>
            <Text style={[styles.callStatus, type, failed && toolStyles.errorText]}>
              {codemodeStatusGlyph(call.status)}
            </Text>
            <View style={styles.callBody}>
              <Text style={[toolStyles.codeText, type]} numberOfLines={1}>
                {call.name}
                {args ? <Text style={styles.callArgs}>{` ${args}`}</Text> : null}
              </Text>
              {call.error ? (
                <Text style={[toolStyles.codeText, type, toolStyles.errorText]}>{call.error}</Text>
              ) : null}
            </View>
            {duration ? <Text style={[type, styles.callDuration]}>{duration}</Text> : null}
          </View>
        )
      })}
    </View>
  )
}

function CodemodeDetail({
  call,
  body,
  fontScale,
  memberId,
  disclosureKey
}: {
  call: NativeChatToolCallBlock
  body: NativeChatToolResultBlock | undefined
  fontScale: number
  memberId?: string
  disclosureKey?: string
}): React.JSX.Element | null {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const metadata = codemodeMetadataOf(call, body)
  const script = codemodeScriptText(call.input)
  const scriptCode = script?.code ?? null
  const type = toolType(fontScale).code
  const segments = useMemo(
    () => (scriptCode ? highlightMobileCode(scriptCode, 'javascript').segments : null),
    [scriptCode]
  )
  if (!script && (metadata?.calls.length ?? 0) === 0) {
    return null
  }
  return (
    <>
      {script ? (
        <>
          <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
            {t('chat.toolSheet.script', 'Script')}
          </Text>
          <MobileNativeChatOwnedScrollView
            rootIdentity={`${memberId ?? call.callId ?? 'codemode'}:script`}
            positionKey={`${disclosureKey ?? call.callId ?? 'codemode'}:script`}
            style={[styles.codeBox, styles.codeScroll]}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
          >
            <Text selectable={INLINE_TEXT_SELECTION} style={[styles.codeText, type]}>
              {segments ? <MobileSyntaxSegments segments={segments} /> : script.code}
            </Text>
          </MobileNativeChatOwnedScrollView>
        </>
      ) : null}
      {metadata && metadata.calls.length > 0 ? (
        <>
          <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
            {t('chat.toolSheet.toolCalls', 'Tool calls')}
          </Text>
          <CodemodeCalls calls={metadata.calls} fontScale={fontScale} />
        </>
      ) : null}
    </>
  )
}

// Defer output diff/highlight work until its row opens.
export function ToolLineDetail({
  call,
  body,
  fullCommand,
  commandLanguage,
  results,
  fontScale,
  disclosureKey,
  memberId,
  inSheet = false,
  fullOutput
}: {
  call: NativeChatToolCallBlock | undefined
  body: NativeChatToolResultBlock | undefined
  fullCommand: string | null
  commandLanguage: string | null
  results: NativeChatWebSearchResult[]
  fontScale: number
  disclosureKey?: string
  memberId?: string
  /** In the step's sheet it spans the sheet, not the transcript's text column. */
  inSheet?: boolean
  fullOutput?: MobileNativeChatFullToolOutput
}): React.JSX.Element {
  const styles = useThemedStyles(toolStylesSheet)
  const t = useMobileTranslation()
  const diff = call
    ? diffFromToolCall(call.name, call.input)
    : body
      ? diffFromText(body.output)
      : null
  const command = useMemo(
    () =>
      !diff && fullCommand && commandLanguage
        ? highlightMobileCode(fullCommand, commandLanguage).segments
        : null,
    [diff, fullCommand, commandLanguage]
  )
  const type = toolType(fontScale).code
  const onLayout = useMobileNativeChatOpenedDetail()
  const codemode = call && isNativeChatCodemodeToolName(call.name)
  return (
    <View style={[styles.detail, inSheet && styles.detailInSheet]} onLayout={onLayout}>
      {results.length > 0 ? <SearchResults results={results} fontScale={fontScale} /> : null}
      {codemode && call ? (
        <CodemodeDetail
          call={call}
          body={body}
          fontScale={fontScale}
          memberId={memberId}
          disclosureKey={disclosureKey}
        />
      ) : null}
      {diff ? <DiffView lines={diff} fontScale={fontScale} /> : null}
      {inSheet && !diff && fullCommand ? (
        <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
          {t('chat.toolSheet.command', 'Command')}
        </Text>
      ) : null}
      {!diff && fullCommand ? (
        <MobileNativeChatOwnedScrollView
          rootIdentity={`${memberId ?? call?.callId ?? 'detail'}:command`}
          positionKey={`${disclosureKey ?? call?.callId ?? 'detail'}:command`}
          style={[styles.codeBox, styles.codeScroll]}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          <Text selectable={INLINE_TEXT_SELECTION} style={[styles.codeText, type]}>
            {command ? <MobileSyntaxSegments segments={command} /> : fullCommand}
          </Text>
        </MobileNativeChatOwnedScrollView>
      ) : null}
      {inSheet && body && !diff ? (
        <Text style={[styles.sheetSection, toolType(fontScale).meta]}>
          {t('chat.toolSheet.output', 'Output')}
        </Text>
      ) : null}
      {body ? (
        <MobileNativeChatToolOutput
          body={body}
          type={type}
          rootIdentity={`${memberId ?? body.callId ?? 'detail'}:output`}
          positionKey={`${disclosureKey ?? body.callId ?? 'detail'}:output`}
          fullOutput={fullOutput}
        />
      ) : null}
    </View>
  )
}
