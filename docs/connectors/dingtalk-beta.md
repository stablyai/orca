# DingTalk Connector Beta

The connector runs on the bot's computer or its paired `orca serve` / `orcad` host. Setup requires a host secret store that can encrypt credentials. Configure `ORCA_DINGTALK_CONNECTOR=1` on that host for testing. An explicit Orca Cloud flag set to false overrides the local opt-in. The local flow works while signed out.

## Connect a bot

Open **Connectors → Add → DingTalk → Show QR code**. The host starts device registration with source `ORCA`. For a source issued to Orca, set `ORCA_DINGTALK_REGISTRATION_SOURCE` on the bot's host. Scan with DingTalk, confirm app creation there, and choose **Connect this robot** in Orca. Closing the scanning step cancels the pending request and discards its unsaved credentials.

Keep the dialog open during phone confirmation, app selection and enterprise approval. Orca keeps polling for `CREATED`, `WAITING`, `SCANNED`, `CREATING`, `SELECTING`, `PUBLISHING`, `APPROVING` and the compatibility states `PENDING`, `PROCESSING` and `CONFIRMING`. On `SUCCESS`, Orca uses the scanner's `user_id` (or legacy `staffId`) as Owner and displays `robot_name` when present. `FAIL` and `EXPIRED` end the session without saving credentials. Only a new manual connection or a scan without a usable identity needs a pairing code.

An idle Stream sends a WebSocket ping every 30 seconds. Only incoming pings, pongs and valid Stream frames refresh the 120-second watchdog. If the gateway stops responding, Orca reconnects with backoff.

To use an existing app, choose **Set up manually**. A robot-shaped digital employee can use this path when it has its own internal application credentials and grants the same Stream and robot APIs.

1. In [DingTalk Developer Console](https://open-dev.dingtalk.com/), create or open an internal app. Add **Robot**, enable the robot and select **Stream** under message receiving mode.
2. In **Permission Management**, grant `qyapi_robot_sendmsg` for proactive messages. Grant `Card.Instance.Write` and `Card.Streaming.Write` for AI cards. [DingTalk app and permission setup](https://help.aliyun.com/zh/quick-bi/user-guide/dingtalk-configuration-guide)
3. In **Version Management and Release**, create and publish a version with the intended organization's users in its visibility range. Copy **Client ID (AppKey)** and **Client Secret (AppSecret)** from the app's credentials page into Orca.
4. If Orca shows **Pair owner**, DM the robot the displayed `pair <code>` command within ten minutes. The connection retains its owner when the secret is changed. To transfer ownership, disconnect the app and set it up for the new owner.
5. Ask by DM or @mention in an internal group. Approval and supported multiple-choice questions use a numbered command such as `1 CODE` in the owner's DM. Use `stop` in the conversation running the task.

**Publish a version and verify that the visibility range is active.** An unpublished app (`versionStatus: INIT`) may receive Stream events while proactive sends fail with `400 invalidParameter.robotCode.notExsit`. Also check the robot code and send permissions. The connector warns about a rejected Markdown send until a Markdown message is delivered, an AI card successfully displays its final answer, or the app connection is recreated. Card and reaction failures alone do not trigger this warning.

### Who can ask

Open **Who can ask** in the DingTalk connector or bot settings and choose **Add**. Select a person by name and confirm access. Orca saves the selected DingTalk account for this application. Typing a name alone never grants access.

- With directory search and user detail permissions, search by name before a teammate has messaged the robot. Orca resolves up to ten directory matches per search and caches names in memory for five minutes.
- Without those permissions, ask the teammate to DM the robot or @mention it in an internal group. Reopen the picker to see recent contacts, including people whose requests were denied. This also works if directory lookup fails.

The host keeps an encrypted list of up to 200 recent senders per installation. Disconnecting removes it. If you previously entered a name as an identifier, remove that entry and select the right person again. Orca does not grant access based on a name match.

Orca reads plain text and concatenates text nodes from `content.richText`, preserving internal line breaks. Images alone are ignored. Messages must come from the same organization, and a group message must mention the robot. Paused bots ignore incoming messages. After pairing, messages such as `pair programming` reach the bot normally.

## Card protocol and scope

| Template                                      | Contract and beta behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `02fcf2f4-5e02-4a85-b672-46d1f715543e.schema` | Public AI template documented with `msgContent`, `flowStatus` and the `card/streaming` API. Orca uses it for one in-place preview and Markdown answer. [DingTalk AI Card protocol](https://github.com/DingTalk-Real-AI/dingtalk-channel-sdk-python/blob/main/SPEC.zh-CN.md#5-ai-%E5%8D%A1%E7%89%87%E5%8D%8F%E8%AE%AE%E4%BA%94%E6%AD%A5)                                                                                                                                                                                                                                                                                                                                 |
| `675cde2f-f526-40cb-b828-f5b2b57b8b77.schema` | Public v2 uses structured blocks (`blockList`) and template-specific status/display variables. Verify rendering, size limits and Stop action availability across Orca test apps before adopting that payload. [v2 template usage and limits](https://github.com/soimy/openclaw-channel-dingtalk/blob/main/docs/user/features/ai-card.md)                                                                                                                                                                                                                                                                                                                                |
| `c2a6355b-9724-4f7e-9653-d33fcb3311bb.schema` | Same-connection callbacks are possible through `/v1.0/card/instances/callback`, using the same Client ID for the card writer and Stream handshake, with `callbackType: "STREAM"`. Verify that a different app can deliver the public form and that a real click provides a verified staff identity, action and form data. Before accepting writes, bind the card instance to its app, turn, prompt, allowed actor, expiry and offered choices. The beta uses owner-only DM commands. [Stream topics](https://open-dingtalk.github.io/developerpedia/docs/learn/stream/protocol/) · [Official callback example](https://github.com/open-dingtalk/dingtalk-card-examples) |

Orca uses the application OpenAPI for final delivery. A rejected or oversized card falls back to Markdown messages split at line and code-fence boundaries. The reply journal retries undelivered work after a host restart. If the provider accepts a message and the host exits before the receipt is written, that message may be repeated. DingTalk group follow-ups require @mention. If the host restarts with an outstanding approval, use the Orca chat to answer it.

## Live smoke test

Use an isolated Orca profile and a dedicated DingTalk app and test group. A second Orca process using the same DingTalk app will compete for callbacks.

- Try QR setup with an approved source. Close while polling, then reopen and finish a new scan. Check that cancellation leaves no connected app.
- Set up a second bot manually. Confirm bad credentials fail, then use a valid secret. Revoke or rotate the secret and verify the detail row offers **Update credentials** and keeps the original owner.
- Try a pairing code in a group, then use it in a DM. Try it again as another user. Confirm the original owner remains.
- As Owner and a listed colleague, try a DM and a group @mention. Check that a regular group message is ignored, that an unlisted colleague gets at most one notice per hour, and that adding them to one app grants nothing on another.
- Check thinking/done reactions, live card updates, final Markdown, and long fenced content. Withhold card permissions and verify the same reply lands as Markdown.
- Test `stop`, an approval sent to the owner, an approval guessed by a member, and a shared-choice question. Separately compare v2 and form behavior on desktop and mobile DingTalk before enabling callbacks.
- During a long task, disconnect the network and reconnect. Restart the Orca host while an answer is owed. Check that the final answer resumes. Repeat on a paired host while signed out of Orca Cloud.
- Export diagnostics from the connector menu. Verify the export only contains connector version and counters, without account identifiers or DingTalk payloads.

## Recover saved credentials

If the host cannot read its credentials, first check whether you can unlock or restore the original keychain. **Update credentials** validates the new secret before replacing an unreadable file. Because the file holds all DingTalk apps on that host, reconnect each other linked robot separately and pair again when prompted. Normal secret rotation with a readable file preserves the owner. You can also disconnect the affected bot. Orca removes the unreadable file when the last link is removed.

## 简体中文

打开 **连接器 → 添加 → 钉钉 → 显示二维码**。如果扫码尚不可用，在开发者后台打开企业内部应用，添加机器人并选择 **Stream 模式**。申请 `qyapi_robot_sendmsg`、`Card.Instance.Write`、`Card.Streaming.Write`，在「版本管理与发布」创建版本并选对可见范围，再回 Orca 填写 Client ID 与 Client Secret。

扫码后，请在确认、选择已有应用、发起发布和等待企业审批期间保持窗口打开。审批通过后，Orca 会在本次注册有效期内继续获取结果，优先按 `user_id` 自动绑定扫码人为 Owner，并显示 `robot_name`。首次手动接入或扫码未返回有效身份时，请在十分钟内**私聊**机器人发送 `pair <code>`。支持富文本中的文字和换行，纯图片会被忽略。群聊每次提问都需 @机器人。运行中可在原会话发送 `stop`，需审批或选择答案时由 Owner 在私聊中按提示发送 `1 CODE`。

**谁可以提问**　从钉钉连接器详情卡或机器人设置进入「谁可以提问」，点击添加，按姓名选择同事并确认授权。Orca 只保存选中的钉钉账号，输入姓名不会自动授权。

- 应用有通讯录搜索和用户详情权限时，可以直接按姓名搜索，同事无须先发消息。每次最多解析 10 个通讯录结果，姓名在内存中缓存 5 分钟。
- 没有通讯录权限时，请同事先私聊机器人，或在内部群里 @ 机器人。重新打开选人列表即可看到同组织的最近联系人，包括提问被拒的同事。通讯录暂时不可用时也可这样添加。

主机按应用加密保存最近 200 位发信人，断开应用时清理。若旧版曾将人名误存为账号，请移除旧条目后重新选人。Orca 不会按同名自动授权。

**手动接入必须发布版本并确认可见范围已生效。** 未发布时 Stream 可能已连通，主动发送仍会报 `400 invalidParameter.robotCode.notExsit`。如详情卡提示拒发，请核对发布状态、可见范围、机器人编码和发信权限。下一条 Markdown 消息发送成功或 AI 卡片最终答案成功定格后，提示会自动消失。仅创建卡片、显示预览或发送表情不会清除提示。

凭据不可读时，先尝试解锁或恢复原钥匙串。选择「更新凭据」并通过校验后，Orca 会重建这台主机的钉钉凭据文件。其他已绑定的机器人需逐一重连，按提示重新配对。原文件可读时，正常轮换密钥会保留 Owner。也可选择断开，最后一个绑定解除后会清理损坏文件。

验收时建议准备一位获准成员、一位未授权成员和两个测试应用，核对扫码取消、密码轮换、跨应用隔离、长消息降级和主机重启后回复。卡片表单回调需现场验证模板与回传身份。排障可从详情菜单导出仅含状态计数的诊断。
