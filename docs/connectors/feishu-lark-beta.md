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

### Receiving attachments

- As the owner or an invited member, send an image, file, voice message or video in a DM or an existing bot thread. Try a rich post with a caption and images. The bot receives the text and saved file paths together. Supported images (JPEG, PNG, GIF and WebP) also go into the turn, subject to the agent's image limits.
- In the main DM, reply directly to a file you sent earlier in that chat. Orca keeps your question if the lookup fails. If a quoted file is unavailable or came from a bot, send it again yourself. If you reply to plain text with just a bot mention, Orca asks for a question at most once an hour per sender and chat.
- In a DM thread, attach the file to your message. Feishu can mark every follow-up as a reply to the thread starter. Orca skips the starter's attachments when it detects this, even if you meant to quote them.
- At group level, reply directly to a file from the owner or an invited member and mention the bot. An unmentioned top-level file alone starts no turn. In an existing bot thread, attach files to the current message.
- Orca looks up only the direct parent in the same chat. It labels quoted attachments for the agent and leaves out the quoted text. Attachments on the new message come first and share the four-attachment limit with quoted files.
- Orca saves files in the chat attachment store on the connector host, including on a paired server. Each file can be up to 20 MiB. Images over 10 MiB are passed by path. Try a sticker or an oversized file and check for a skip notice. A failed download leaves the rest of the post intact.
- Both setup methods request [message resource access](https://open.feishu.cn/document/server-docs/im-v1/message/get-2) (`im:message:readonly`) and [group message lookup](https://open.feishu.cn/document/server-docs/im-v1/message/get) (`im:message.group_msg`). If an older app lacks access or approval is pending, check its published permissions. Restricted messages may still block downloads.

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

### 接收附件

- 主人或受邀成员可以在私聊或已有的机器人话题里发送图片、文件、语音和视频。试发带文字和图片的富文本，确认机器人同时收到正文和附件路径。JPEG、PNG、GIF 和 WebP 图片会在代理允许的大小和数量范围内随本轮发送。
- 在私聊主界面直接回复自己在该聊天里发过的文件。回查失败时仍会保留当前问题。如果引用的附件不可用或文件由机器人发出，请自行重新发送文件。如果回复纯文字消息时只 @ 机器人，Orca 会提示你补充问题，同一聊天内对同一人每小时最多提示一次。
- 在私聊话题里，请把文件附在当前消息中。飞书可能把每条跟帖都标成对话题首条消息的回复。Orca 识别出这种情况后会跳过首条消息的附件，即使你确实想引用它。
- 在群聊顶层直接回复主人或受邀成员发的文件并 @ 机器人。单独在群里发文件不会触发机器人。在已有的机器人话题里，请把附件放在当前消息中。
- Orca 仅回查同一聊天中直接回复的那条消息，会向智能体标明引用附件的来源，不转发被引用的正文。优先处理当前消息的附件，连同引用附件每次最多接收 4 个。
- 文件保存在运行连接器的主机（含配对服务器）的聊天附件目录。每个文件上限 20 MiB。超过 10 MiB 的图片只提供路径。可用贴纸或超限文件验证跳过提示。部分附件下载失败时，仍会保留其余内容。
- 两种设置方式均已申请[下载消息资源](https://open.feishu.cn/document/server-docs/im-v1/message/get-2)所需的 `im:message:readonly` 和[回查群消息](https://open.feishu.cn/document/server-docs/im-v1/message/get)所需的 `im:message.group_msg`。旧应用缺权限或群消息权限仍在审批时，请检查已发布版本的权限。保密消息仍可能禁止下载。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
