import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { repairTranslatedValue } from './locale-translation-policy.mjs'

const repairZh = (key, enValue, localeValue) =>
  repairTranslatedValue({ key, enValue, localeValue, locale: 'zh' })

test('zh keeps 代理 for SSH and authentication agents and 智能体 only for AI agents', () => {
  assert.equal(
    repairZh(
      'settings.ssh.hint',
      'Optional. SSH agent is used by default.',
      '可选，默认使用 SSH 代理'
    ),
    '可选，默认使用 SSH 代理'
  )
  assert.equal(
    repairZh(
      'install.recovery',
      'No usable authentication agent answered the privileged install request.',
      '没有可用的身份验证代理响应特权安装请求'
    ),
    '没有可用的身份验证代理响应特权安装请求'
  )
  assert.equal(repairZh('threads.finished', 'Agent finished', '代理已完成'), '智能体已完成')
  assert.equal(
    repairZh('threads.finishedUnread', 'Agent finished · Unread', '代理已完成 · 未读'),
    '智能体已完成 · 未读'
  )
})

test('zh 检测到 repair does not double the 已 the value already carries', () => {
  assert.equal(
    repairZh(
      'mcp.detectedServers_other',
      '{{detected}} detected · {{count}} servers',
      '已检测到 {{detected}} 个 · {{count}} 个服务器'
    ),
    '已检测到 {{detected}} 个 · {{count}} 个服务器'
  )
  assert.equal(
    repairZh('hooks.detected', '<yaml>orca.yaml</yaml> detected', '检测到 <yaml>orca.yaml</yaml>'),
    '已检测 <yaml>orca.yaml</yaml>'
  )
  assert.equal(repairZh('hooks.missing', 'No hooks detected', '未检测到钩子'), '未检测到钩子')
})

test('zh 检测到 repair leaves the attributive 检测到的 and a negated 检测到 alone', () => {
  assert.equal(
    repairZh(
      'coverage.other',
      'All {{value0}} detected agents have the skill.',
      '检测到的 {{value0}} 个智能体均已具备该技能'
    ),
    '检测到的 {{value0}} 个智能体均已具备该技能'
  )
  assert.equal(
    repairZh(
      'continuation.agentUnavailable',
      '{{agent}} was not detected on this workspace host.',
      '未在此工作区主机上检测到 {{agent}}'
    ),
    '未在此工作区主机上检测到 {{agent}}'
  )
  assert.equal(
    repairZh(
      'members.upgradedToGit',
      'Detected a Git repository and added {{name}} as Git',
      '检测到 Git 仓库，已将 {{name}} 作为 Git 成员添加'
    ),
    '已检测 Git 仓库，已将 {{name}} 作为 Git 成员添加'
  )
})

test('the transcript new-rows marker is a label, not the 新建 action word', () => {
  assert.equal(repairZh('components.native-chat.newRowsMarker', 'New', '新消息'), '新消息')
  assert.equal(repairZh('tab.bar.newTerminal', 'New', '新建'), '新建')
})
