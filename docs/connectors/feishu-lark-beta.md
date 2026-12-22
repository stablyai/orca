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

### Native progress (Feishu)

Expand the connected Feishu app under the bot’s **Connectors** and turn on **Show progress in Feishu’s thinking bubble**. It is off by default. On the next task, the native bubble keeps a history of the activity and current plan steps shared with the chat. Anyone who can see the conversation can see that history. Orca sends no private reasoning or raw tool output.

Use **Stop** in the bubble to cancel only its matching live turn. Queued follow-ups stay in order and continue automatically; the existing status-card Stop keeps its conversation-level cancellation behavior. The existing status card and final answer still work if the app or client lacks native progress support. For manual setup, keep the `card.action.trigger` callback enabled.

Turning this off prevents new bubbles, including queued follow-ups that reuse an existing status card. Turns already running still finish their bubbles. Previously sent history remains visible.

Before rolling back to a host without native progress support, turn this off, let active and queued tasks settle, and confirm in Feishu that all bubbles have closed. Keep the updated host online to retry any remaining closures. Older hosts cannot process closure receipts and may discard them when rewriting state. Recovery retains up to 50 idle receipts per app in addition to receipts owned by live writers or in-flight completion requests, and a crash before state is saved can also lose receipts, so automatic closure is best effort.

### Core Verification Checklist

1. **Direct message:** Send `Summarize today's deploy` to your newly created app (for example `Scout`). Verify the `👀` reaction, live-updating status card with **Stop**, and final answer card.
2. **Group `@mention` & threads:** Add the app to a test group and send `@Scout check staging logs`. Confirm a thread opens, then send an unmentioned follow-up inside that thread.
3. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds, invited **Who can ask** members can answer or approve prompts, and uninvited people are refused.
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
2. 选择 **Feishu (中国大陆)**，点击 **Show QR code**。
3. 使用飞书手机端「扫一扫」扫描二维码（或点击 **Open in browser**）并确认创建专属应用。
   - 若企业开启了应用审核，可点击 **Copy admin approval link** 将审批链接发给管理员，审批完成后点击 **Check again**。
4. 如需手动配置，可点击 **Set up manually**：在开发者后台创建自建应用、导入权限 JSON，将 `App ID` 与 `App Secret` 粘贴到 Orca 并点击 **Connect**；随后按弹窗中的 **Finish in Feishu** 步骤，以「长连接」方式订阅 `im.message.receive_v1` 与 `card.action.trigger`，发布版本，并在私聊中发送弹窗显示的 `pair <code>` 消息完成绑定。

> Lark（国际版）目前仅支持上述手动配置，不提供扫码创建。

### 飞书原生进度

在机器人的「连接器」中展开已连接的飞书应用，开启「在飞书原生思考气泡中显示进度」。此选项默认关闭。下一次任务开始后，气泡会保留已向会话公开的操作和当前计划步骤。能看到会话的人都能查看这些记录。Orca 不会发送模型的私有推理或原始工具输出。

点击气泡中的「终止」仅停止匹配的当前轮次，保留同会话排队追问并依序自动继续。原有进度卡片的终止仍按会话级取消处理。若飞书应用或客户端不支持此功能，原有进度卡片和最终回复仍然可用。手动配置时请保留 `card.action.trigger` 回调。

关闭此选项后，新任务（包括复用原有进度卡片的排队追问）不再创建原生气泡，已开始的任务仍会完成其气泡。已经发送的历史不会删除。

回退到不支持原生进度的旧版前，请先关闭此选项，等待运行中和排队任务结束，并在飞书中确认所有气泡均已关闭；若仍有气泡未关闭，请保留当前主机在线以重试。旧版主机不会处理这些关闭记录，重写状态文件后可能丢失尚未完成的恢复记录。每个应用最多保留 50 条闲置恢复记录，活跃 writer 和正在关闭的记录另行保留，异常退出发生在状态保存前也可能丢失记录，因此不能保证所有历史气泡都能自动关闭。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
