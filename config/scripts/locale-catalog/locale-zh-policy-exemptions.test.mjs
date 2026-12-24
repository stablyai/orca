import { strict as assert } from 'node:assert'
import { test } from 'vitest'

import { repairTranslatedValue } from './locale-translation-policy.mjs'

const repairZh = (key, enValue, localeValue) =>
  repairTranslatedValue({ key, enValue, localeValue, locale: 'zh' })

test('zh keeps 代理 for SSH and authentication agents and writes 智能体 only for AI agents', () => {
  assert.equal(
    repairZh(
      'settings.ssh.hint',
      'Optional. SSH agent is used by default.',
      '可选，默认使用 SSH 代理'
    ),
    '可选，默认使用 SSH 代理'
  )
  assert.equal(repairZh('settings.ssh.key', 'SSH key agent', 'SSH 密钥代理'), 'SSH 密钥代理')
  assert.equal(
    repairZh(
      'install.recovery',
      'No usable authentication agent answered the privileged install request.',
      '没有可用的身份验证代理响应特权安装请求'
    ),
    '没有可用的身份验证代理响应特权安装请求'
  )
  assert.equal(repairZh('ssh.forwarding', 'Agent forwarding', '代理转发'), '代理转发')
  assert.equal(
    repairZh(
      'ssh.forwardingHint',
      'Enable agent forwarding to share keys',
      '启用代理转发以共享密钥'
    ),
    '启用代理转发以共享密钥'
  )
  // A placeholder name is not the word "agent".
  assert.equal(
    repairZh('chat.name', '{{targetAgent}} proxy', '{{targetAgent}} 代理'),
    '{{targetAgent}} 代理'
  )

  assert.equal(repairZh('threads.finished', 'Agent finished', '代理已完成'), '智能体已完成')
  assert.equal(
    repairZh('threads.finishedUnread', 'Agent finished · Unread', '代理已完成 · 未读'),
    '智能体已完成 · 未读'
  )
  // "SSH agent" in SSH-workspace browser routing is the remote AI agent; only the key can tell.
  assert.equal(
    repairZh(
      'settings.browser.sshWorkspaceRouting.optionDeviceTooltip',
      "Use this device's network (pauses SSH agent control).",
      '使用此设备的网络（暂停 SSH 代理控制）'
    ),
    '使用此设备的网络（暂停 SSH 智能体控制）'
  )
  assert.equal(
    repairZh(
      'settings.browser.sshWorkspaceRouting.deviceAgentControlPausedNote',
      'SSH agent browser control paused while using this device.',
      '使用此设备时，SSH 代理浏览器控制已暂停'
    ),
    '使用此设备时，SSH 智能体浏览器控制已暂停'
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

test('zh 检测到 repair fires only where 检测到 opens a clause', () => {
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
  assert.equal(repairZh('devices.none', 'No devices detected', '没有检测到设备'), '没有检测到设备')
  assert.equal(
    repairZh('files.untracked', 'Untracked files detected', '未跟踪文件已检测完毕'),
    '未跟踪文件已检测完毕'
  )
  assert.equal(
    repairZh(
      'members.upgradedToGit',
      'Detected a Git repository and added {{name}} as Git',
      '检测到 Git 仓库，已将 {{name}} 作为 Git 成员添加'
    ),
    '已检测 Git 仓库，已将 {{name}} 作为 Git 成员添加'
  )
  assert.equal(
    repairZh('devices.found', 'Connected. New device detected', '连接成功，检测到新设备'),
    '连接成功，已检测新设备'
  )
  assert.equal(
    repairZh(
      'devices.state',
      'Connected. The detected device is ready',
      '连接成功，检测到的设备已就绪'
    ),
    '连接成功，检测到的设备已就绪'
  )
})

test('zh "New" badges and tags keep their label; the 新建 action word stays for buttons', () => {
  for (const [key, zh] of [
    ['components.native-chat.newRowsMarker', '新消息'],
    ['agentCliUpdate.newBadge', '新'],
    ['auto.components.skills.install.rowNew', '新增'],
    ['components.contextualTours.badgeNew', '新功能'],
    ['featureTips.eyebrowNew', '新功能']
  ]) {
    assert.equal(repairZh(key, 'New', zh), zh)
  }
  assert.equal(repairZh('tab.bar.newTerminal', 'New', '新的终端'), '新建')
})
