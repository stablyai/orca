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
4. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds, invited **Who can ask** members can answer or approve prompts, and uninvited people are refused.
5. **Who can ask:** Have an uninvited teammate `@mention` the app (expect one plain-text decline per hour). Add them under **Who can ask** in Orca and confirm their next mention succeeds.
6. **Long replies:** Trigger a response larger than 24 KB and confirm Orca posts a summary card plus a `reply.md` file attachment.
7. **Sleep / reconnect:** Sleep your computer for a few minutes and wake it; verify WebSocket reconnects automatically with no duplicate replies.

### Optional Group Regex Triggers (Off by Default)

In the connector settings under **Group regex triggers**, the bot owner can configure a per-group safe regex (for example `^(alert|incident|oncall)\b`) to wake the bot from human messages in a normal group's main chat without `@mention`:

- Requires `im:message.group_msg` ("Read all messages in group chats") and `im.message.receive_v1` subscribed via persistent connection; existing **Who can ask**, Stop, and approval limits remain unchanged, and `@mentions` always still work.
- **Downgrade & backup boundary:** Older Orca hosts ignore `larkGroupRegexTriggers` (reverting to `@mention`-only routing) and will drop the unknown field if they re-save the bot record. Back up your saved bot record (or configured regex patterns) before downgrading if you want to restore them after upgrading again.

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

### 普通群主聊天正则触发（默认关闭）

如需在普通群主聊天中无需 `@` 即按正文内容唤醒，可由 Bot 所有者在飞书连接设置的**群正则触发**中按群单独添加、启停、编辑或清除安全正则表达式（支持中文、锚点 `^`/`$` 与交替 `|`，例如 `^(告警|故障|oncall\b)`）：

- 需确认应用已开通**获取群组中所有消息**权限（`im:message.group_msg`），且已在**事件与回调**中通过长连接订阅 `im.message.receive_v1` 并发布版本；缺失时设置页会给出明确提示。
- 仅匹配获授权普通群内真人的主聊天正文（不影响私聊、话题群、已有话题或未匹配消息），严格遵守原有「谁可以提问」、停止与审批权限，并保留 `@` 正常触发。
- **降级与备份边界**：若降级回不支持该字段的旧版 Orca 主机，旧版会忽略 `larkGroupRegexTriggers`（自动回退为仅 `@` 触发），但一旦旧版主机重新保存该 Bot 配置，将会丢弃该未知字段；如需在降级后再恢复规则，请先备份 Bot 配置或规则文本。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
