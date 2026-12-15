# Feishu (飞书) & Lark Connector — Beta Testing Guide

> **Scope:** Local-only connector running directly on your computer or paired `orca serve` / `orcad` host. Credentials stay on the host and are never sent to Orca Cloud. They are encrypted when the host has a secret store; an `orcad` host running a disposable profile, or with plaintext storage explicitly enabled, stores them unencrypted. No VPN is required for Feishu traffic (`open.feishu.cn`).

---

## English Guide

### Prerequisites

- An Orca desktop or paired server build with local Feishu / Lark support (on by default; no Orca Cloud sign-in required).
- A **Feishu (中国大陆)** account with the mobile app installed for QR scanning, or a **Lark (International)** account that can create a Custom App in the Lark Developer Console.
- At least one group chat (for `@mention` and thread tests) and optionally a teammate to verify `Who can ask`.

### Setup

Open **Connectors → Add → Feishu / Lark**, choose your region and how much group traffic the bot may read. Feishu sets up with a QR scan; Lark (International) sets up manually.

#### Group-message modes

| Mode                                            | Tenant scope asked for                                                         | What reaches the bot                                                                     | Admin approval                                                                      |
| ----------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| **Only when mentioned** (default for a new app) | no group read; the 10 base scopes including `im:message.group_at_msg:readonly` | direct messages, and group `@mentions` (a mention inside a thread continues that thread) | not needed for reading groups                                                       |
| **Every group message**                         | adds `im:message.group_msg` (sensitive)                                        | everything above, plus unmentioned follow-ups in a group thread                          | may be required; the panel then shows **Pending admin approval** with an admin link |

**Only when mentioned** is the right choice for most orgs: nothing is asked of an admin, and `@mention` in a group starts a thread that Orca answers. It gives up one thing — an unmentioned follow-up inside a group thread. **That is enforced by Feishu, not by Orca:** without `im:message.group_msg` the platform only pushes group messages that `@mention` the app, so the bot never sees the follow-up at all and Orca has nothing to route. Granting group read is the only way back to unmentioned follow-ups, and the mode picker is where that grant is chosen — there is no separate toggle.

The mode is picked during setup and stored with the app. To change it, remove the connector and set it up again with the mode you want. Granting `im:message.group_msg` in the Feishu console does not change the stored mode: while an app stays in **Only when mentioned**, Orca answers group messages only when they `@mention` it — but the grant still lets Feishu push unmentioned group traffic to the app, so revoke the scope if the org must not receive it at all.

**Downgrade caveat:** an Orca build from before this choice existed keeps working against the app, but it does not understand the stored mode. If that build saves connector data — adding, updating or removing any Feishu / Lark app rewrites the whole file — it drops both the mode and the pending-publication marker. After you upgrade again the app is treated as the legacy default, **Every group message**: the access check can then report the group-read scope as pending admin approval and offer an admin approval link for access you never asked for, or as unknown when it cannot classify the response, in which case no warning appears. It never reports the scope as missing, and a downgrade is not guaranteed to stay quiet: when the check lands on pending approval, the prompt comes back. Once an admin grants the scope, unmentioned follow-ups in a thread route again. To reset it, upgrade first, then remove and re-add every affected connector with **Only when mentioned** — the rewrite drops the saved mode for every app in that host's connector store, not just the one that was edited. Do not leave an older Orca build running against an app that must stay mention-only.

#### Feishu (中国大陆): QR scan

1. Choose **Feishu (中国大陆)** and how much group traffic the bot may read, then click **Show QR code**.
2. Scan the QR code with the Feishu mobile app, or click **Open in browser**, and confirm app creation.
   - In **Every group message** mode the QR request includes group-message access (`im:message.group_msg`), and the created app may wait for an admin: click **Copy admin approval link**, send it to an admin, and click **Check again** once approved. In **Only when mentioned** mode that scope is not requested, so no approval link is ever shown.
3. To use an app you create yourself instead, click **Set up manually** and follow the Lark steps below in the Feishu Developer Console.

#### Lark (International): manual setup

1. Choose **Lark**, how much group traffic the bot may read, then click **Set up manually**.
2. Click **Open Lark Developer Console** and click **Create Custom App**, named after your Orca agent.
3. In **Add Features**, enable **Bot**. In **Permissions & Scopes**, batch-import the permissions JSON (**Copy permissions JSON** in the dialog — it matches the mode you picked: no `im:message.group_msg` in **Only when mentioned**).
4. In **Credentials & Basic Info**, copy the **App ID** (for example `cli_a1b2c3d4e5f60001`) and **App Secret** into Orca and click **Connect**. Orca connects first, then shows the remaining console steps under **Finish in Lark**:
   1. **Events & Callbacks → Event configuration:** set Subscription mode to **Receive events through persistent connection**, then **Verify** and **Save**.
   2. **Add Events:** add `im.message.receive_v1` (Messenger tab → "Message received").
   3. **Callback configuration:** choose persistent connection, **Save**, then add `card.action.trigger`.
   4. **Version Management & Release:** create a version and publish.
   5. Direct message the app in Lark. If Orca shows a `pair <code>` message, send exactly that message so Orca knows you own the app; the dialog switches to the connected screen once it arrives.

### Core Verification Checklist

1. **Direct message:** Send `Summarize today's deploy` to your newly created app (for example `Scout`). Verify the `👀` reaction, live-updating status card with **Stop**, and final answer card.
2. **Group `@mention` & threads:** Add the app to a test group and send `@Scout check staging logs`. Confirm a thread opens. In **Every group message** mode, send an unmentioned follow-up inside that thread and confirm it is answered; in **Only when mentioned** mode confirm the same follow-up is never delivered (Feishu does not push it without group read) and that another `@Scout …` continues the thread.
3. **Interactive cards:** Trigger an approval or question prompt and click a button on both desktop and mobile. Confirm the card resolves within 3 seconds, invited **Who can ask** members can answer or approve prompts, and uninvited people are refused.
4. **Who can ask:** Have an uninvited teammate `@mention` the app (expect one plain-text decline per hour, no thread). Add them under **Who can ask** in Orca and confirm their next mention succeeds.
5. **Long replies:** Trigger a response larger than 24 KB and confirm Orca posts a summary card plus a `reply.md` file attachment.
6. **Sleep / reconnect:** Sleep your computer for a few minutes and wake it; verify WebSocket reconnects automatically with no duplicate replies.

### Exporting Redacted Diagnostics

Open the connector's **⋯** menu and choose **Export diagnostics** to copy a redacted JSON bundle to your clipboard. The bundle includes **only**:

- `region`, `orcaVersion`, `platform`, masked `appId` (`cli_****0001`),
- WebSocket state and the last 20 state transitions,
- Last 20 API error statuses/codes and query-stripped endpoint paths,
- Group-message permission status (`active` / `pending_admin` / `missing` / `unknown` / `not_requested`; `not_requested` is mention-only mode).

Secrets (`App Secret`, tokens), message contents, usernames, and chat/org names are **never** included.

---

## 简体中文测试指南（飞书中国大陆）

### 准备工作

- 支持本地飞书 / Lark 连接器的 Orca 版本（默认开启，无需登录 Orca Cloud）。
- 已安装 **飞书** 手机客户端（用于扫码创建应用）。连接飞书无需 VPN，Orca 直接从本机连接 `open.feishu.cn`。
- 一个测试群组（可选邀请一位同事验证「谁可以提问」权限控制）。

### 扫码连接步骤

1. 在 Orca 中打开 **Connectors → Add → Feishu / Lark**。
2. 选择 **Feishu (中国大陆)**，再选择机器人能读取多少群消息：
   - 「仅在被 @ 时」（Only when mentioned，新建应用默认）：不申请 `im:message.group_msg`，只接收私聊与群内 `@机器人` 消息（在已有话题里 `@` 也会续接该话题）。无需管理员审批；**代价**是话题里不带 `@` 的追问收不到。注意这是**飞书平台的限制，不是 Orca 的开关**：没有 `im:message.group_msg` 权限，飞书根本不会把未 `@` 机器人的群消息推给应用，所以机器人收不到、Orca 也无从路由；要恢复未 `@` 追问，唯一办法是授予群消息读取权限。
   - 「所有群消息」（Every group message）：额外申请 `im:message.group_msg`（敏感权限），话题内不带 `@` 的追问也能继续。企业可能要求管理员审批；面板会显示 **等待管理员审批** 与审批链接。
3. 点击 **Show QR code**，使用飞书手机端「扫一扫」扫描二维码（或点击 **Open in browser**）并确认创建专属应用。
   - 仅「所有群消息」模式会带上群消息权限申请，若企业开启了应用审核，可点击 **Copy admin approval link** 将审批链接发给管理员，审批完成后点击 **Check again**。
4. 如需手动配置，可点击 **Set up manually**：在开发者后台创建自建应用、导入权限 JSON（内容随所选模式变化）、将 `App ID` 与 `App Secret` 粘贴到 Orca 并点击 **Connect**；随后按弹窗中的 **Finish in Feishu** 步骤，以「长连接」方式订阅 `im.message.receive_v1` 与 `card.action.trigger`，发布版本，并在私聊中发送弹窗显示的 `pair <code>` 消息完成绑定。

**授予权限不等于切换模式：** 在飞书后台补授 `im:message.group_msg` 不会改变应用已保存的模式。应用仍是「仅在被 @ 时」时，Orca 只在被 `@` 时回答；但该权限已让飞书开始把未 `@` 的群消息推给应用，如果组织不允许接收这些消息，请撤回该权限，而不是只在 Orca 里换模式。

**降级注意：** 本功能之前的 Orca 版本仍能读取并使用该应用，但不认识保存的模式。若旧版在此时保存连接器数据（新增、更新或移除任一飞书 / Lark 应用都会整份重写），模式与「等待应用版本发布」标记会一并丢失；升级回来后应用按旧版默认的「所有群消息」处理，随后的权限探测会把群消息读取权限报成待审批，并给出管理员审批链接；无法归类响应时报成未知，此时不显示提示。它不会报成缺失（missing），降级后也不保证一直无提示：探测一旦走到待审批，审批提示就会重新出现。权限一旦获批，话题内未 `@` 的追问又会被路由。重设方法：先升级，再逐个移除受影响的连接器并重新以「仅在被 @ 时」连接——旧版触发的整份重写会清掉该主机连接器存储里**所有**应用保存的模式，不只是被编辑的那个。需要保持仅 `@` 的应用，不要让旧版 Orca 继续运行。

> Lark（国际版）目前仅支持上述手动配置，不提供扫码创建。

### 反馈问题与导出脱敏诊断信息

如遇异常，请在连接器详情页右上角点击 **⋯ → Export diagnostics** 复制脱敏诊断 JSON，并在反馈中附上：

1. 组织类型（个人/未认证团队管理员、已认证企业管理员、或企业普通成员）
2. 出错步骤与飞书端提示截图
3. 预期与实际结果
4. 导出的脱敏诊断 JSON（不含 `App Secret`、Token、聊天内容、用户名或群名）
