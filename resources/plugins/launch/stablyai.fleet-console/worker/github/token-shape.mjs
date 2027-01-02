/**
 * GitHub token 的**形状**校验与脱敏（D43）。
 *
 * 这里只管形状，不管有效性：一条形状合规但已撤销的 PAT 仍然会被写进加密存储（宿主/GitHub
 * 才会拒），而一条明显不是 token 的输入（空串、粘贴坏掉的 prompt、`password123`）在进宿主
 * 之前就被挡下。理由见简报：别把垃圾写进加密存储。
 *
 * 凭据纪律：本模块的任何返回值与 reason 都**不含输入内容**，只有长度与枚举原因。
 * 错误消息一律过 `redactSecret`（口径与 worker/github/pr.mjs 的私有 redact 一致——
 * 那边不导出，所以这里独立一份，而不是把 pr.mjs 拖进依赖）。
 */

/** token 长度上限：GitHub 现役最长的 fine-grained PAT 约 93 字符，255 给未来留余量又挡住整段粘贴。 */
export const GITHUB_TOKEN_MAX_LENGTH = 255

/**
 * 认得的 token 前缀形状：
 * - `gh[pousr]_` = classic / OAuth / user-to-server / server-to-server / refresh token；
 * - `github_pat_` = fine-grained PAT；
 * - 40 位小写十六进制 = 2021 之前的老 token。
 * 主体只允许 base64-url 安全字符，所以任何含空白 / 换行 / 标点的粘贴都进不来。
 */
const TOKEN_SHAPE_RE =
  /^(?:gh[pousr]_[A-Za-z0-9_-]{20,255}|github_pat_[A-Za-z0-9_-]{20,255}|[0-9a-f]{40})$/

/** 控制字符 / 空白（含首尾）——出现即拒，不做「擦掉空白后继续」的宽容处理（首尾除外）。 */
const WHITESPACE_OR_CONTROL_RE = /[\s\x00-\x1f\x7f]/

/**
 * 校验并归一 token 输入。
 * @param {unknown} value 请求入参里的 token 字段（未经信任）
 * @returns {{ ok: true, token: string, length: number }
 *   | { ok: false, reason: 'missing'|'empty'|'too-long'|'has-whitespace'|'not-a-pat-shape', length: number }}
 *   `length` = 去掉首尾空白后的长度（形状不合格时也给，便于诊断「粘错了」而不是「没粘」），
 *   它不是内容，可以进审计；`reason` 是闭集，可以进错误消息。
 */
export function classifyGithubToken(value) {
  if (typeof value !== 'string') {
    return { ok: false, reason: 'missing', length: 0 }
  }
  const token = value.trim()
  if (token === '') {
    return { ok: false, reason: 'empty', length: 0 }
  }
  if (token.length > GITHUB_TOKEN_MAX_LENGTH) {
    return { ok: false, reason: 'too-long', length: token.length }
  }
  // 首尾空白已经 trim 掉，剩下的内部空白/控制字符说明这不是一条 token（多半是整段粘贴）。
  if (WHITESPACE_OR_CONTROL_RE.test(token)) {
    return { ok: false, reason: 'has-whitespace', length: token.length }
  }
  if (!TOKEN_SHAPE_RE.test(token)) {
    return { ok: false, reason: 'not-a-pat-shape', length: token.length }
  }
  return { ok: true, token, length: token.length }
}

/**
 * 把文本里出现的 token 全部替换为 `[redacted]`（抛错/落审计前的兜底）。
 * @param {string|null|undefined} token
 * @param {unknown} text
 */
export function redactSecret(token, text) {
  const s = String(text ?? '')
  if (typeof token !== 'string' || token === '') {
    return s
  }
  return s.split(token).join('[redacted]')
}
