# DingTalk (钉钉) Connector — Beta Testing Guide

> **Scope:** Local-only connector running directly on your computer or paired `orca serve` / `orcad` host. The robot's Client Secret stays on that host and is never sent to Orca Cloud. It is encrypted when the host has a secret store; an `orcad` host running a disposable profile, or with plaintext storage explicitly enabled, stores it unencrypted. Orca talks to `api.dingtalk.com` and `oapi.dingtalk.com` directly (through your proxy settings) using DingTalk's Stream mode, so no public callback URL is needed.

---

## English Guide

### Prerequisites

- An Orca build with the local DingTalk connector (on by default; no Orca Cloud sign-in required).
- A DingTalk account in an organization where you may create internal apps, with the DingTalk mobile app for QR scanning, **or** an existing enterprise internal app robot (Stream mode) and its Client ID / Client Secret.
- Optionally a test group with the robot in it.

### Setup

Open **Connectors → Add → DingTalk**.

#### Create a new robot with a QR scan

1. Click **Show QR code** and scan it with the DingTalk app, then confirm. DingTalk creates an internal app with a robot (a "Claw" robot) in your organization and hands Orca its credentials.
2. Orca connects and shows a **pair** step: find the new robot in DingTalk and send it the message shown (for example `pair 123456`) in a direct chat. The dialog switches to connected once it arrives. DingTalk does not tell Orca who scanned the code, so pairing is how Orca learns who the owner is.

#### Use an existing robot (manual)

1. Click **Use an existing robot**.
2. In the DingTalk Developer Console (`open-dev.dingtalk.com`), open the robot's app (or create an internal app with a **Robot**), set the robot's message receiving mode to **Stream**, grant robot messaging and AI card permissions, and publish a version.
3. Paste the **Client ID** (AppKey) and **Client Secret** (AppSecret) and click **Connect**, then send the `pair <code>` message as above.

Digital employees (数字员工) backed by a robot connect the same way, with that robot's Client ID and Secret (the role's `client_id`). Digital employees published as `local_agent` through DEAP have no robot credentials and are not supported yet.

> Use a robot that no other program is connected to (OpenClaw, `dws dev connect`, dsh-dingtalk, another Orca host): DingTalk splits a robot's messages between all its Stream connections.

### How people ask

- **Direct message** the robot.
- In a **group**, `@` the robot. Messages that don't mention it are ignored. Each group is one ongoing conversation.
- While it works, the asker's message gets a `🤔Thinking` reaction and a live AI card shows progress; the card turns into the answer and the reaction into `🥳Done`. If the app can't use AI cards, the answer arrives as Markdown messages (long answers are split, up to 8 messages).
- Send `stop` (or `停止`) to stop the running turn. Approvals and questions arrive as a numbered list; reply `1 ABC123` (in a group: `@robot 1 ABC123`). Approvals are owner-only.
- People who are not the owner and not under **Who can ask** get one notice per hour and nothing reaches the agent. People appear in the Who can ask picker after they message the robot.

### Core Verification Checklist

1. **QR:** Show QR code → scan → confirm → pair → connected.
2. **Manual:** paste Client ID + Secret → pair → connected. A wrong secret shows "DingTalk did not accept those credentials".
3. **Direct message:** ask a question; verify the Thinking reaction, the progress card, and the final answer on the card.
4. **Group:** `@robot` a question in a test group and get an answer; an un-mentioned message gets no reply.
5. **Restart:** quit Orca while a turn runs and reopen it: the turn resumes and its answer lands on the same card.
6. **Who can ask:** a teammate who isn't invited gets one notice; add them under Who can ask and ask again.
7. **Diagnostics:** **⋯ → Export diagnostics** copies a redacted JSON bundle.

### Redacted Diagnostics

The bundle includes **only** the Orca version, platform, masked Client ID (`ding****abcd`), the Stream state and its last 20 transitions (no detail text), the last 20 API errors (known API paths, HTTP status, DingTalk error code), whether an owner is bound, the Who can ask count, and whether AI cards work. Secrets, tokens, session webhooks, staff ids, conversation ids, names and message text are never included.

---

## 简体中文测试指南

### 准备工作

- 支持本地钉钉连接器的 Orca 版本（默认开启，无需登录 Orca Cloud）。
- 可创建企业内部应用的钉钉账号并安装钉钉手机 App 用于扫码；或一个已有的企业内部应用机器人（Stream 模式）及其 Client ID / Client Secret。

### 连接步骤

在 Orca 中打开 **连接器 → 添加 → 钉钉**。

- **扫码新建机器人：** 点击 **显示二维码**，用钉钉 App 扫码并确认，钉钉会在你的组织中创建一个带机器人的内部应用（Claw 机器人）。随后在钉钉中私聊这个新机器人，发送弹窗中显示的 `pair <绑定码>`，完成所有者绑定。钉钉不会告诉 Orca 是谁扫的码，所以需要这一步确认所有者。
- **使用已有机器人：** 点击 **使用已有机器人**，在钉钉开发者后台将机器人的消息接收模式设为 **Stream 模式**、授予机器人消息与 AI 卡片权限并发布版本，然后粘贴 **Client ID（AppKey）** 和 **Client Secret（AppSecret）**，点击 **连接**，再私聊发送 `pair <绑定码>`。
- **数字员工：** 由机器人承载的数字员工用同样方式连接，填写其机器人的 Client ID 和 Secret。通过 DEAP 发布为 `local_agent` 的数字员工没有机器人凭证，暂不支持。

> 请使用没有被其他程序（OpenClaw、`dws dev connect`、dsh-dingtalk、另一台 Orca）连接的机器人：钉钉会把同一个机器人的消息分发到它的所有 Stream 连接上。

### 使用方式

- 私聊机器人，或在群里 @ 机器人提问；群里未 @ 的消息会被忽略，每个群是一个持续的对话。
- 处理中：提问消息会出现 `🤔Thinking` 表情，AI 卡片实时显示进度；完成后卡片变成答案，表情变为 `🥳Done`。如果应用无法使用 AI 卡片，答案会以 Markdown 消息发送（过长会拆成最多 8 条）。
- 发送 `stop` 或 `停止` 可停止当前任务。审批和提问会以编号列表发送，回复 `1 ABC123`（群里回复 `@机器人 1 ABC123`）；审批只有所有者可以操作。
- 既不是所有者、也不在 **谁可以提问** 中的人，每小时只会收到一次提示，消息不会发给智能体。

### 反馈问题

请在连接器详情页点击 **⋯ → 导出诊断信息**，附上脱敏的诊断 JSON（不含 Client Secret、Token、会话 ID、人员 ID、姓名或聊天内容），以及出错步骤、钉钉端提示截图、预期与实际结果。
