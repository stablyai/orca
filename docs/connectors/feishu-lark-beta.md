# Feishu (飞书) & Lark Connector — Beta Testing Guide

> **Scope:** Local-only connector running directly on your computer or paired `orca serve` / `orcad` host. Credentials stay on the host and are never sent to Orca Cloud. They are encrypted when the host has a secret store; an `orcad` host running a disposable profile, or with plaintext storage explicitly enabled, stores them unencrypted. No VPN is required for Feishu traffic (`open.feishu.cn`).

---

## English Guide

### Prerequisites

- An Orca desktop or paired server build with local Feishu / Lark support (on by default; no Orca Cloud sign-in required).
- A **Feishu (中国大陆)** account with the mobile app installed for QR scanning, or a **Lark (International)** account that can create a Custom App in the Lark Developer Console.
- At least one group chat (for `@mention`, quote and thread tests) and optionally a teammate to verify `Who can ask`.

### Setup

Open **Connectors → Add → Feishu / Lark** and pick the one your account is on: **Feishu (中国大陆)** (`feishu.cn`) or **Lark** (`larksuite.com`). A QR code opens; **Set up manually** is under it. **Back** returns to the choice and keeps the keys you typed. On a paired computer with an older Orca, Lark opens the manual setup right away.

#### Feishu (中国大陆): QR scan

1. Choose **Feishu (中国大陆)**.
2. Scan the QR code with the Feishu mobile app, or click **Open in browser**, and confirm app creation.
   - Orca requests group-message access (`im:message.group_msg`) at setup so quotes of an answer and thread replies are heard without repeating `@mention`, and so a new question comes with the last group messages. If your org requires admin approval, click **Copy admin approval link**, send it to an admin, and click **Check again** once approved.
3. To use an app you create yourself instead, click **Set up manually** and follow the Lark steps below in the Feishu Developer Console.

#### Lark (International): manual setup

1. Choose **Lark**, then **Set up manually**.
2. Click **Open console** and choose **Create Custom App**, named after your Orca agent.
3. In **Add Features**, enable **Bot**. In **Permissions & Scopes**, batch-import the permissions JSON (**Copy permissions** in the dialog).
4. In **Credentials & Basic Info**, copy the **App ID** (for example `cli_a1b2c3d4e5f60001`) and **App Secret** into Orca and click **Connect**. Orca connects first, then shows the remaining console steps under **Finish in Lark**:
   1. **Events & Callbacks → Event configuration:** set Subscription mode to **Receive events through persistent connection**, then **Verify** and **Save**.
   2. **Add Events:** add `im.message.receive_v1` (Messenger tab → "Message received").
   3. **Callback configuration:** choose persistent connection, **Save**, then add `card.action.trigger`.
   4. **Version Management & Release:** create a version and publish.
   5. Direct message the app in Lark. If Orca shows a `pair <code>` message, send exactly that message so Orca knows you own the app; the dialog switches to the connected screen once it arrives.

#### A company's own Feishu or Lark server

In the manual setup, open **Advanced** under the keys and type the address of your server's Developer Console, for example `open.example.com`.

- Only HTTPS is used. A path is dropped, and a server that redirects is refused.
- The App ID, App Secret and everything Orca sends go only to that address. The server names the WebSocket address for live messages; Orca opens it only over `wss://` and only on the same host or the same company domain (for example `ws.example.com`). If the server does not answer, Orca shows an error and never tries the public one.
- If your company signs its own certificates, install its certificate on the computer that runs Orca.
- The same App ID on another server is another app. To change the address, remove the app and add it again; the people under **Who can ask** are chosen anew. **Update credentials** changes only the App Secret.
- An older Orca on the same computer can't use such an app: it shows it as disconnected. A paired computer needs a current Orca too; until then **Advanced** says so.
- The QR code works only with the public Feishu and Lark.

### Core Verification Checklist

1. **Direct message:** Send `Summarize today's deploy` to your newly created app (for example `Scout`). Verify the `👀` reaction, live-updating status card with **Stop**, and final answer card.
2. **Group `@mention`:** Add the app to a test group and send `@Scout check staging logs`. Confirm the answer is a normal message that quotes yours, then quote that answer without a mention to follow up. A quick question leaves only the answer; after 20 seconds a status card with **Stop** appears. Before that, quoting your question with `stop` stops it.
3. **Threads:** Mention the app inside a thread, then send an unmentioned follow-up there. The follow-up shows only the reaction until its first step or question, then the status card; a follow-up the assistant stays silent on leaves nothing if it took no step, and a short `Done` line if it did.
   - **Require `@mention` in topics (optional):** Under **Settings → Bots → Connectors → Feishu / Lark → Group topics**, the bot owner can turn on **Require `@mention` in topics** (off by default). This keeps `im:message.group_msg` read access intact while ignoring any group-topic follow-up—including typed answers to open questions—that does not include a structured `@mention` of the current bot (unmentioned replies, `@other`, `@all`, or plain-text `@BotName` are ignored before calling the model); open question cards in gated group topics prompt you to `@mention` the bot. Applies to group topic replies only (no exemption for group owners or admins); direct messages, main group chat quote replies, interactive card buttons, and `Stop` keep existing behavior.
4. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds, invited **Who can ask** members can answer or approve prompts, and uninvited people are refused.
5. **Who can ask:** Have an uninvited teammate `@mention` the app (expect one plain-text decline per hour). Add them under **Who can ask** in Orca and confirm their next mention succeeds.
6. **Long replies:** Trigger a response larger than 24 KB and confirm Orca posts a summary card plus a `reply.md` file attachment.
7. **Sleep / reconnect:** Sleep your computer for a few minutes and wake it; verify WebSocket reconnects automatically with no duplicate replies.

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
2. 选择 **Feishu (中国大陆)**（`feishu.cn`），随即显示二维码。选错时点击 **Back** 返回重新选择，已填写的密钥会保留。
3. 使用飞书手机端「扫一扫」扫描二维码（或点击 **Open in browser**）并确认创建专属应用。
   - 若企业开启了应用审核，可点击 **Copy admin approval link** 将审批链接发给管理员，审批完成后点击 **Check again**。
4. 如需手动配置，可点击 **Set up manually**：在开发者后台创建自建应用、导入权限 JSON，将 `App ID` 与 `App Secret` 粘贴到 Orca 并点击 **Connect**；随后按弹窗中的 **Finish in Feishu** 步骤，以「长连接」方式订阅 `im.message.receive_v1` 与 `card.action.trigger`，发布版本，并在私聊中发送弹窗显示的 `pair <code>` 消息完成绑定。

#### 私有化部署的飞书

在手动配置中展开密钥下方的 **Advanced**，填写贵公司服务器的开发者后台地址，例如 `open.example.com`。

- 仅使用 HTTPS。App ID、App Secret 及所有请求只发送到该地址；服务器无响应时 Orca 会提示错误，绝不会改用公网服务器。
- 如果公司使用自签证书，请先在运行 Orca 的电脑上安装该证书。
- 旧版 Orca 无法使用此类应用；已配对的电脑也需要更新 Orca。

> 使用 Lark（国际版）时请选择 **Lark**（`larksuite.com`），步骤相同。

### 可选开关：群话题追问需 @ 提及

在 **Settings → Bots → Connectors → Feishu / Lark → 群话题** 下，所有者可为单个应用开启 **话题追问需 @ 提及**（默认关闭，保留旧行为）：

- 保留读取群消息权限（`im:message.group_msg`），下次 `@` 机器人在话题中追问时仍可读取话题上下文。
- 开启后，群话题（含已跟进话题）中的每条追问及开放问题的文本作答在调用模型前都必须包含指向当前机器人的结构化 `@mention`；未 `@`、只 `@` 他人、`@all` 或仅文本同名均会被静默忽略，群话题内待输入回答的问题卡片也会提示需 `@` 当前机器人。
- 仅影响群内话题回复（无群主或管理员免 @ 豁免）；私聊、群聊主会话（群里的主聊天区）引用回复、交互卡片按钮点击、权限校验和 Stop 行为仍按原有规则处理。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
