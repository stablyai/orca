/**
 * F-726 第 2 轮 §2.2：E1 凭据注入弹层（buildTokenRow + buildTokenModal）从 editor/board.tsx 的
 * mountBoard 闭包里逐字搬出来（逐字证明见 board-token-modal.test.ts 的 sha256 断言）。
 *
 * 唯一的接缝差异是那一行草稿写回：`tokenDraft = input.value` → `setTokenDraft(input.value)`。
 * 草稿的**权威副本仍在 board.tsx 的 mount 闭包里**（E1 凭据纪律 + dispose 擦草稿），本模块只在每次
 * 渲染时接一份现取的只读快照、把写回交给 deps，自己一个状态都不持（F-718 无状态闸）。
 *
 * 快照字段名与闭包变量名逐字一致，正文才能除接缝外一字不动。tokenModalOpen / tokenStatusSeq 不在
 * 快照里：前者是「要不要渲染」的开关、后者是在途序号，两者都留在 board.tsx。
 */
import { el, withTestId } from './board-tree-dom-layout'

/** fleet.githubTokenStatus 的无内容投影（board-projection.mjs 的 tokenView 返回体）。 */
type TokenStatusView = {
  state: 'configured' | 'absent' | 'unknown'
  label: string
  lengthText: string
  setAtText: string
  protection: string | null
  protectionText: string
  unavailable: boolean
  keyText: string
}

/** fleet.setGithubToken 的写后回执（只取无内容字段）。 */
type TokenWriteReceiptView = {
  lengthText: string
  protectionText: string
  verifiedText: string
  keyText: string
}

/** fleet.clearGithubToken 的清除回执（只取无内容字段）。 */
type TokenClearReceiptView = {
  outcome: 'cleared' | 'noop' | 'unconfirmed' | 'unknown'
  label: string
  ok: boolean
  detailText: string
  protectionText: string
  keyText: string
}

/** 一次渲染的 token 读数快照——九个字段全是只读值，来自 board.tsx 的 mount 闭包。 */
export type TokenModalSnapshot = {
  tokenStatus: TokenStatusView | null
  tokenStatusNote: string | null
  tokenDraft: string
  tokenSubmitting: boolean
  tokenReceipt: TokenWriteReceiptView | null
  tokenError: string | null
  tokenClearing: boolean
  tokenClearResult: TokenClearReceiptView | null
  tokenClearError: string | null
}

/** 弹层要回调的四个动作 + 草稿写回——全由 board.tsx 注入，本模块不自行发请求。 */
export type TokenModalDeps = {
  closeTokenModal: () => void
  submitGithubToken: (input: HTMLInputElement | null) => Promise<void>
  clearGithubToken: () => Promise<void>
  fetchTokenStatus: () => Promise<void>
  setTokenDraft: (value: string) => void
}

/** 弹层里的「字段：值」行（值一律 textContent，防注入且永不回显凭据）。 */
const buildTokenRow = (testId: string, label: string, value: string): HTMLElement => {
  const row = withTestId(el('div', 'token-row'), testId)
  const key = el('span', 'k')
  key.textContent = label
  const val = el('span', 'v tabular')
  val.textContent = value
  row.append(key, val)
  return row
}

/**
 * E1 凭据注入弹层：上半是 fleet.githubTokenStatus 的三态读数（审核人不接触明文即可确认），
 * 下半是一次性输入框。protection === 'unavailable' 时给出响亮警示并禁用提交——
 * M3 卡的是宿主/系统层，让人在这台机器上反复试只会浪费一轮派发。
 */
export const buildTokenModal = (
  {
    tokenStatus,
    tokenStatusNote,
    tokenDraft,
    tokenSubmitting,
    tokenReceipt,
    tokenError,
    tokenClearing,
    tokenClearResult,
    tokenClearError
  }: TokenModalSnapshot,
  {
    closeTokenModal,
    submitGithubToken,
    clearGithubToken,
    fetchTokenStatus,
    setTokenDraft
  }: TokenModalDeps
): HTMLElement => {
  const layer = withTestId(el('div', 'modal-layer'), 'token-modal-layer')
  layer.setAttribute('role', 'presentation')
  layer.addEventListener('click', closeTokenModal)

  const modal = withTestId(el('div', 'modal'), 'token-modal')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-label', 'GitHub token 注入与清除')
  modal.addEventListener('click', (event) => event.stopPropagation())
  layer.appendChild(modal)

  const head = el('div', 'modal-head')
  head.textContent = 'GitHub token（一次性注入）'
  modal.appendChild(head)

  const body = el('div', 'modal-body')

  const statusLabel = el('div', 'section-label')
  statusLabel.textContent = '当前状态'
  body.appendChild(statusLabel)
  const status = tokenStatus
  body.appendChild(
    buildTokenRow('token-status-state', '状态', status === null ? '尚未读取' : status.label)
  )
  body.appendChild(
    buildTokenRow('token-status-length', '长度', status === null ? '—' : status.lengthText)
  )
  body.appendChild(
    buildTokenRow(
      'token-status-setat',
      '写入时间',
      status === null || status.setAtText === '' ? '—' : status.setAtText
    )
  )
  body.appendChild(
    buildTokenRow(
      'token-status-protection',
      '宿主加密存储',
      status === null ? '未知' : status.protectionText
    )
  )
  if (tokenStatusNote !== null) {
    const note = withTestId(el('div', 'token-note'), 'token-status-note')
    note.textContent = `状态读取失败：${tokenStatusNote}`
    body.appendChild(note)
  }

  if (status?.unavailable === true) {
    const warning = withTestId(el('div', 'token-warning'), 'token-unavailable')
    warning.setAttribute('role', 'alert')
    warning.textContent =
      '本机宿主加密存储不可用，写入会被宿主拒绝。M3 的 PR 门卡在宿主/系统层（钥匙串/加密存储起不来），' +
      '与看板无关——先修好本机的宿主加密存储再注入，重复提交不会成功。'
    body.appendChild(warning)
  }

  const injectLabel = el('div', 'section-label')
  injectLabel.textContent = '注入'
  body.appendChild(injectLabel)

  const field = el('label', 'field')
  const fieldLabel = el('span')
  fieldLabel.textContent = '粘贴 GitHub token（不回显、不落盘，提交即清空）'
  const input = withTestId(el('input', 'token-input'), 'token-input')
  // 密码态 = 不回显；autocomplete=new-password 挡宿主/内核记住这条凭据。
  input.setAttribute('type', 'password')
  input.setAttribute('autocomplete', 'new-password')
  input.setAttribute('autocapitalize', 'none')
  input.setAttribute('spellcheck', 'false')
  input.setAttribute('aria-label', 'GitHub token（一次性输入，提交后立即清空）')
  input.value = tokenDraft
  input.addEventListener('input', () => {
    setTokenDraft(input.value)
  })
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      void submitGithubToken(input)
    }
  })
  field.appendChild(fieldLabel)
  field.appendChild(input)
  body.appendChild(field)

  const hint = withTestId(el('div', 'token-note'), 'token-hint')
  hint.textContent =
    '注入是一次性的：无论成功还是被拒，输入框都会当场清空，重试要重新粘贴。' +
    '形状（ghp_/gho_/ghu_/ghs_/ghr_ 或 github_pat_ 前缀，或 40 位十六进制旧 token）由 worker 判定，' +
    '被拒时下面显示的就是 worker 给的原因，输入内容不会出现在看板的任何地方。'
  body.appendChild(hint)

  if (tokenReceipt !== null) {
    const ok = withTestId(el('div', 'token-row'), 'token-result')
    ok.setAttribute('role', 'status')
    const okLabel = el('span', 'k')
    okLabel.textContent = '已写入'
    const okValue = el('span', 'v tabular')
    okValue.textContent = `长度 ${tokenReceipt.lengthText} · 加密存储 ${tokenReceipt.protectionText} · ${tokenReceipt.verifiedText}`
    ok.append(okLabel, okValue)
    body.appendChild(ok)
    if (tokenReceipt.keyText !== '') {
      body.appendChild(buildTokenRow('token-result-key', '存储键', tokenReceipt.keyText))
    }
  }

  if (tokenError !== null) {
    const alertEl = withTestId(el('div', 'action-error'), 'token-error')
    alertEl.setAttribute('role', 'alert')
    alertEl.textContent = tokenError
    body.appendChild(alertEl)
  }

  // 清除：写错了 / 测试值留宿时的出口。没有它「注入→读回→清除」这段闭环只能靠命令行，
  // 而那正是凭据纪律禁的通道（明文进 argv）。
  const clearLabel = el('div', 'section-label')
  clearLabel.textContent = '清除'
  body.appendChild(clearLabel)

  const clearBtn = withTestId(el('button', 'btn danger'), 'token-clear')
  clearBtn.setAttribute('type', 'button')
  clearBtn.textContent = tokenClearing ? '清除中…' : '清除本机 token'
  if (tokenClearing || tokenSubmitting) {clearBtn.setAttribute('disabled', 'disabled')}
  clearBtn.addEventListener('click', () => void clearGithubToken())
  body.appendChild(clearBtn)

  if (tokenClearResult !== null) {
    const receipt = withTestId(el('div', 'token-row'), 'token-clear-result')
    receipt.setAttribute('role', tokenClearResult.ok ? 'status' : 'alert')
    const receiptLabel = el('span', 'k')
    receiptLabel.textContent = tokenClearResult.label
    const receiptValue = el('span', 'v tabular')
    receiptValue.textContent = `${tokenClearResult.detailText} · 加密存储 ${tokenClearResult.protectionText}`
    receipt.append(receiptLabel, receiptValue)
    body.appendChild(receipt)
    if (tokenClearResult.keyText !== '') {
      body.appendChild(buildTokenRow('token-clear-result-key', '存储键', tokenClearResult.keyText))
    }
  }

  if (tokenClearError !== null) {
    const alertEl = withTestId(el('div', 'action-error'), 'token-clear-error')
    alertEl.setAttribute('role', 'alert')
    alertEl.textContent = tokenClearError
    body.appendChild(alertEl)
  }

  modal.appendChild(body)

  const foot = el('div', 'modal-foot')
  const refresh = withTestId(el('button', 'btn ghost'), 'token-refresh')
  refresh.setAttribute('type', 'button')
  refresh.textContent = '重新读取'
  refresh.addEventListener('click', () => void fetchTokenStatus())
  foot.appendChild(refresh)
  const close = withTestId(el('button', 'btn ghost'), 'token-close')
  close.setAttribute('type', 'button')
  close.textContent = '关闭'
  close.addEventListener('click', closeTokenModal)
  foot.appendChild(close)
  const submit = withTestId(el('button', 'btn primary'), 'token-submit')
  submit.setAttribute('type', 'button')
  submit.textContent = tokenSubmitting ? '注入中…' : '注入'
  // 清除进行中同样闸住注入：两个请求并发打到宿主，落点顺序没人保证。
  if (tokenSubmitting || tokenClearing || status?.unavailable === true) {
    submit.setAttribute('disabled', 'disabled')
    if (status?.unavailable === true) {
      submit.setAttribute('title', '宿主加密存储不可用，写入会被拒绝')
    }
  }
  submit.addEventListener('click', () => void submitGithubToken(input))
  foot.appendChild(submit)
  modal.appendChild(foot)

  return layer
}
