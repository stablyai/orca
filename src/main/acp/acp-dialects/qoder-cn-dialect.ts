import type { AcpDialect } from './acp-dialect'

// `--list-models` names a built-in model only by its display name; the chat server accepts its key,
// listed as `<name>[ (default)]`. A name several models share stays unresolved.
export const QODER_CN_ACP_DIALECT: AcpDialect = {
  unlistedChatModel: (value, listed) => {
    const named = listed.filter((model) => model.label.replace(/ \(default\)$/, '') === value)
    return named.length === 1 ? { model: named[0].id, fastMode: 'false', thinking: 'false' } : null
  }
}
