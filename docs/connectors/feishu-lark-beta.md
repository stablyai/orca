# Feishu (飞书) & Lark Connector — Beta Testing Guide

> **Scope:** Local-only connector running directly on your computer or paired `orca serve` / `orcad` host. Credentials stay encrypted on the host and are never sent to Orca Cloud. No VPN is required for Feishu traffic (`open.feishu.cn`).

---

## English Guide

### Prerequisites

- An Orca desktop or paired server build with local Feishu / Lark support (on by default; no Orca Cloud sign-in required).
- A **Feishu (中国大陆)** or **Lark (International)** account with the mobile app installed for QR scanning.
- At least one group chat (for `@mention` and thread tests) and optionally a teammate to verify `Who can ask`.

### Setup (QR Scan-to-Create)

1. Open **Connectors → Add → Feishu / Lark**.
2. Choose **Feishu (中国大陆)** (`open.feishu.cn`) or **Lark** (`open.larksuite.com`) and click **Show QR code**.
3. Scan the QR code with your Feishu or Lark mobile app and confirm app creation.
   - If you picked the wrong region by mistake, Orca switches automatically between Feishu and Lark as soon as you scan.
   - Orca requests group-message access (`im:message.group_msg`) at setup so threads can accept follow-up replies without repeating `@mention`. If your org requires admin approval, copy the Admin Console link from the dialog and click **Check again** once approved.
4. _(Manual fallback)_ Click **Set up manually with App ID & Secret**, create a Custom App in the Developer Console, batch-import the copied permissions JSON, enable **Long Connection** with `im.message.receive_v1` and `card.action.trigger`, and paste your `App ID` (for example `cli_a1b2c3d4e5f60001`) and `App Secret`.

### Core Verification Checklist

1. **Direct message:** Send `Summarize today's deploy` to your newly created app (for example `Scout`). Verify the `👀` reaction, live-updating status card with **Stop**, and final answer card.
2. **Group `@mention` & threads:** Add the app to a test group and send `@Scout check staging logs`. Confirm a thread opens, then send an unmentioned follow-up inside that thread.
3. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds and non-owners cannot approve owner-only prompts.
4. **Who can ask:** Have an uninvited teammate `@mention` the app (expect one plain-text decline per hour, no thread). Add them under **Who can ask** in Orca and confirm their next mention succeeds.
5. **Long replies:** Trigger a response larger than 24 KB and confirm Orca posts a summary card plus a `reply.md` file attachment.
6. **Sleep / reconnect:** Sleep your computer for a few minutes and wake it; verify WebSocket reconnects automatically with no duplicate replies.

### Exporting Redacted Diagnostics

Open the connector's **⋯** menu and choose **Export diagnostics** to copy a redacted JSON bundle to your clipboard. The bundle includes **only**:

- `region`, `orcaVersion`, `platform`, masked `appId` (`cli_****0001`),
- WebSocket state and the last 20 state transitions,
- Last 20 API error statuses/codes and query-stripped endpoint paths,
- Group-message permission status (`active` / `pending_admin` / `missing` / `unknown`).

Secrets (`App Secret`, tokens), message contents, usernames, and chat/org names are **never** included.

---

## 简体中文测试指南（飞书中国大陆）

### 准备工作

- 支持本地飞书 / Lark 连接器的 Orca 版本（默认开启，无需登录 Orca Cloud）。
- 已安装 **飞书** 手机客户端（用于扫码创建应用）。连接飞书无需 VPN，Orca 直接从本机连接 `open.feishu.cn`。
- 一个测试群组（可选邀请一位同事验证「谁可以提问」权限控制）。

### 扫码连接步骤

1. 在 Orca 中打开 **Connectors → Add → Feishu / Lark**。
2. 选择 **Feishu (中国大陆)**（`open.feishu.cn`），点击 **Show QR code**。
3. 使用飞书手机端「扫一扫」扫描二维码并确认创建专属应用。
   - 若误选了 Lark，使用飞书扫码后 Orca 会自动切换回飞书区域。
   - 若企业开启了应用审核，可复制弹窗中的管理后台审批链接发给管理员，审批完成后点击 **Check again**。
4. 如需手动配置，可点击 **Set up manually with App ID & Secret**，按步骤复制权限 JSON 并开启「长连接（Long Connection）」订阅 `im.message.receive_v1` 与 `card.action.trigger`。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
