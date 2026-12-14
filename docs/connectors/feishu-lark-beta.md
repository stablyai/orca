# Feishu (飞书) & Lark Connector — Beta Testing Guide

> **Scope:** Local-only connector running directly on your computer or paired `orca serve` / `orcad` host. Credentials stay on the host and are never sent to Orca Cloud. They are encrypted when the host has a secret store; an `orcad` host running a disposable profile, or with plaintext storage explicitly enabled, stores them unencrypted. No VPN is required for Feishu traffic (`open.feishu.cn`).

---

## English Guide

### Prerequisites

- An Orca desktop or paired server build with local Feishu / Lark support (on by default; no Orca Cloud sign-in required).
- A **Feishu (中国大陆)** account with the mobile app installed for QR scanning, or a **Lark (International)** account that can create a Custom App in the Lark Developer Console.
- At least one group chat (for `@mention` and thread tests) and optionally a teammate to verify `Who can ask`.

### Setup

Open **Connectors → Add → Feishu / Lark** and choose your region. Feishu sets up with a QR scan; Lark (International) sets up manually.

#### Feishu (中国大陆): QR scan

1. Choose **Feishu (中国大陆)** and click **Show QR code**.
2. Scan the QR code with the Feishu mobile app, or click **Open in browser**, and confirm app creation.
   - Orca requests group-message access (`im:message.group_msg`) at setup so threads can accept follow-up replies without repeating `@mention`. If your org requires admin approval, click **Copy admin approval link**, send it to an admin, and click **Check again** once approved.
3. To use an app you create yourself instead, click **Set up manually** and follow the Lark steps below in the Feishu Developer Console.

#### Lark (International): manual setup

1. Choose **Lark** and click **Set up manually**.
2. Click **Open Lark Developer Console** and click **Create Custom App**, named after your Orca agent.
3. In **Add Features**, enable **Bot**. In **Permissions & Scopes**, batch-import the permissions JSON (**Copy permissions JSON** in the dialog).
4. In **Credentials & Basic Info**, copy the **App ID** (for example `cli_a1b2c3d4e5f60001`) and **App Secret** into Orca and click **Connect**. Orca connects first, then shows the remaining console steps under **Finish in Lark**:
   1. **Events & Callbacks → Event configuration:** set Subscription mode to **Receive events through persistent connection**, then **Verify** and **Save**.
   2. **Add Events:** add `im.message.receive_v1` (Messenger tab → "Message received").
   3. **Callback configuration:** choose persistent connection, **Save**, then add `card.action.trigger`.
   4. **Version Management & Release:** create a version and publish.
   5. Direct message the app in Lark. If Orca shows a `pair <code>` message, send exactly that message so Orca knows you own the app; the dialog switches to the connected screen once it arrives.

### Core Verification Checklist

1. **Direct message:** Send `Summarize today's deploy` to your newly created app (for example `Scout`). Verify the `👀` reaction, live-updating status card with **Stop**, and final answer card.
2. **Group `@mention` & threads:** Add the app to a test group and send `@Scout check staging logs`. Confirm a thread opens, then send an unmentioned follow-up inside that thread.
3. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds and non-owners cannot approve owner-only prompts.
4. **Who can ask:** Have an uninvited teammate `@mention` the app (expect one plain-text decline per hour, no thread). Add them under **Who can ask** in Orca and confirm their next mention succeeds.
5. **Long replies:** Trigger a response larger than 24 KB and confirm Orca posts a summary card plus a `reply.md` file attachment.
6. **Sleep / reconnect:** Sleep your computer for a few minutes and wake it; verify WebSocket reconnects automatically with no duplicate replies.
7. **Proactive DM:** From the app's bot chat, run `orca feishu post @owner --text 'hello from me'`; the message arrives as a card in the owner's DM (not a member's or a group), and replying to it continues that chat. Then create an automation with `--results-to feishu` and confirm its next result arrives there.

### Proactive messages from your bot

A paired app's owner does not have to speak first. The bot can start a message in its own DM with the
owner, and an automation can put its result there:

- **From a bot's chat or automation run:** `orca feishu post @owner --text '<text>'` (or
  `--text-file <path>`). `--app <app id>` picks the app when the bot has more than one.
- **From an automation:** `orca automations create --bot <name> --results-to feishu ...` (or
  `feishu:owner`). The run's final message is posted to that DM; `automations show` prints
  `results to: your Feishu DM`.

The destination is always the owner identity on the app's credential — the same trusted owner the
DM reply path uses. A member's DM and a group are refused, and the refusal is said in the run and
logged, so nothing leaves Orca by default. When your app was paired before this feature, the first
proactive post goes by the owner's `open_id` (the same DM thread, with no behavior change); the chat
id Lark returns is kept for that owner afterwards. The owner's reply continues the same Orca chat when
that DM already has one. There is no settings switch to add or turn on.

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
2. 选择 **Feishu (中国大陆)**，点击 **Show QR code**。
3. 使用飞书手机端「扫一扫」扫描二维码（或点击 **Open in browser**）并确认创建专属应用。
   - 若企业开启了应用审核，可点击 **Copy admin approval link** 将审批链接发给管理员，审批完成后点击 **Check again**。
4. 如需手动配置，可点击 **Set up manually**：在开发者后台创建自建应用、导入权限 JSON，将 `App ID` 与 `App Secret` 粘贴到 Orca 并点击 **Connect**；随后按弹窗中的 **Finish in Feishu** 步骤，以「长连接」方式订阅 `im.message.receive_v1` 与 `card.action.trigger`，发布版本，并在私聊中发送弹窗显示的 `pair <code>` 消息完成绑定。

> Lark（国际版）目前仅支持上述手动配置，不提供扫码创建。

### 让机器人主动给你发消息

绑定了主人的应用不必等主人先说话。机器人可以在与主人的私聊里主动发一条消息，自动化也能把结果发到这里：

- **在机器人的对话或自动化运行里：** `orca feishu post @owner --text '<文本>'`（或用 `--text-file <路径>`）；一个机器人有多个应用时用 `--app <app id>` 指定。
- **在自动化里：** `orca automations create --bot <名称> --results-to feishu ...`（也可写 `feishu:owner`）。这次运行的最后一条消息会发到这个私聊；`automations show` 会显示 `results to: your Feishu DM`。

目的地只可能是应用凭据上记录的主人身份（与私聊回复用的是同一个主人校验）：同事的私聊和群聊一律拒绝，拒绝原因会写进这次运行并记日志，默认不会发出任何消息。如果应用是在此功能之前完成绑定的，第一条主动消息会用主人的 `open_id` 发到同一个私聊（行为不变）；之后会记住 Lark 返回的会话 id。主人直接回复这条消息时，会继续同一个 Orca 对话（该私聊已经绑定时）。没有需要新增或打开的设置开关。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
