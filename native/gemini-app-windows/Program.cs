using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

internal sealed class GeminiAppFailure : Exception
{
    public readonly string Code;

    public GeminiAppFailure(string code, string message) : base(message)
    {
        Code = code;
    }
}

internal sealed class GeminiAppSurface
{
    public int ProcessId;
    public IntPtr Handle;
    public AutomationElementCollection Elements;
    public AutomationElement Composer;
    public AutomationElement History;
    public string AccountFingerprint;
    public string ComposerText;
}

internal sealed class ReaderGroup
{
    public AutomationElement Element;
    public List<string> Segments;
    public bool HasBegin;
    public bool HasEnd;
    public bool HasMarkerDescendant;
}

internal static class Program
{
    private const string Marker = "Orca";
    private const int MaxRequestChars = 256 * 1024;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
    {
        MaxJsonLength = MaxRequestChars * 2
    };
    private static readonly HashSet<string> UserLabels = new HashSet<string>(
        new[] { "user", "you", "you said", "user message", "your message" },
        StringComparer.OrdinalIgnoreCase);
    private static readonly HashSet<string> AssistantLabels = new HashSet<string>(
        new[] { "assistant", "gemini", "gemini said", "assistant response", "gemini response" },
        StringComparer.OrdinalIgnoreCase);
    private static string BoundSessionId;
    private static string BoundAccountFingerprint;
    private static string BoundConversationId;
    private static int BoundProcessId;
    private static IntPtr BoundWindowHandle;
    private static string InsertedTag;
    private static string InsertedPrompt;
    private static string ActiveTag;
    private static bool ActiveTurnSettled;
    private static string LastReaderCensus = "";
    private static string LastInsertCensus = "";

    [STAThread]
    private static int Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            object requestId = null;
            Dictionary<string, object> response;
            try
            {
                if (line.Length > MaxRequestChars)
                    throw new GeminiAppFailure("invalid_request", "Gemini helper request exceeded its size limit.");
                Dictionary<string, object> request =
                    Json.Deserialize<Dictionary<string, object>>(line);
                if (request == null)
                    throw new GeminiAppFailure("invalid_request", "Gemini helper request was not an object.");
                request.TryGetValue("requestId", out requestId);
                response = Handle(request);
                response["ok"] = true;
            }
            catch (GeminiAppFailure error)
            {
                response = new Dictionary<string, object>
                {
                    { "ok", false }, { "code", error.Code }, { "error", error.Message }
                };
            }
            catch (Exception)
            {
                response = new Dictionary<string, object>
                {
                    { "ok", false },
                    { "code", "tree_drift" },
                    { "error", "Gemini App UI Automation failed. No fallback action was attempted." }
                };
            }
            if (requestId != null)
                response["requestId"] = requestId;
            Console.WriteLine(Json.Serialize(response));
            Console.Out.Flush();
        }
        return 0;
    }

    private static Dictionary<string, object> Handle(Dictionary<string, object> request)
    {
        string operation = StringValue(request, "op");
        if (operation == "find")
        {
            GeminiAppSurface surface = FindWindow();
            return new Dictionary<string, object>
            {
                { "pid", surface.ProcessId },
                { "hwnd", surface.Handle.ToInt64() }
            };
        }
        if (operation == "verify")
        {
            string sessionId = RequiredString(request, "sessionId");
            if (sessionId.Length > 128)
                throw new GeminiAppFailure("invalid_request", "Gemini helper session id is too long.");
            GeminiAppSurface surface = BindPreparedSurface(sessionId);
            return new Dictionary<string, object>
            {
                { "conversation", BoundConversationId },
                { "composerText", surface.ComposerText },
                { "busy", false },
                { "approvalPending", false },
                { "loggedOut", false },
                { "accountFingerprint", surface.AccountFingerprint }
            };
        }
        if (operation == "insert")
            return Insert(request);
        if (operation == "send")
            return Send(request);
        if (operation == "wait")
            return Wait(request);
        if (operation == "read")
            return Read(request);
        throw new GeminiAppFailure("invalid_request", "Gemini helper operation is not supported.");
    }

    private static GeminiAppSurface BindPreparedSurface(string sessionId)
    {
        GeminiAppSurface surface = FindWindow();
        if (IsLoggedOut(surface.Elements))
            throw new GeminiAppFailure("logged_out", "Gemini App is signed out. Sign in to Gemini App, then retry.");
        if (HasApprovalDialog(surface.Elements))
            throw new GeminiAppFailure("approval_pending", "Gemini App has a pending dialog. Resolve it in the app, then retry.");

        List<AutomationElement> histories = FindByClass(surface.Elements, "chat-history");
        List<AutomationElement> composers = FindComposer(surface.Elements);
        if (histories.Count != 1 || composers.Count != 1)
            throw TreeDriftAt("bind histories=" + histories.Count + " composers=" + composers.Count);
        surface.History = histories[0];
        surface.Composer = composers[0];
        VerifyChatMode(surface.Elements);

        string composerValue = ReadComposer(surface.Composer);
        bool composerEmpty = IsComposerEmpty(surface.Composer, composerValue);
        if (!composerEmpty &&
            !String.Equals(composerValue.Trim(), Marker, StringComparison.Ordinal))
            throw SurfaceNotPreparedWhy(
                "Composer held " + composerValue.Length + " chars: " + DescribeText(composerValue) +
                " (not empty, not the prepared marker).");
        int turnGroups = CountTurnGroups(surface.History);
        if (turnGroups != 0)
            throw SurfaceNotPreparedWhy(
                "History already holds " + turnGroups + " turn groups (chat is not blank).");
        if (FindButtons(surface.Elements, "Stop response").Count != 0)
            throw new GeminiAppFailure("busy", "Gemini App is already generating a response.");
        if (BoundSessionId != null &&
            (!String.Equals(BoundSessionId, sessionId, StringComparison.Ordinal) ||
             BoundProcessId != surface.ProcessId ||
             BoundWindowHandle != surface.Handle))
            throw TreeDrift();
        if (BoundAccountFingerprint != null &&
            !String.Equals(BoundAccountFingerprint, surface.AccountFingerprint, StringComparison.Ordinal))
            throw new GeminiAppFailure(
                "account_changed",
                "The signed-in Gemini account changed. Restore the original account, then retry.");
        BoundSessionId = sessionId;
        BoundProcessId = surface.ProcessId;
        BoundWindowHandle = surface.Handle;
        BoundAccountFingerprint = surface.AccountFingerprint;
        BoundConversationId = BoundConversationId ?? Guid.NewGuid().ToString("N");
        surface.ComposerText = composerEmpty ? "" : composerValue;
        return surface;
    }

    private static GeminiAppSurface InspectBoundSurface(Dictionary<string, object> request)
    {
        return InspectBoundSurface(request, false);
    }

    private static GeminiAppSurface InspectBoundSurface(Dictionary<string, object> request, bool skipChatMode)
    {
        string sessionId = RequiredString(request, "sessionId");
        string conversation = RequiredString(request, "conversation");
        if (BoundSessionId == null ||
            !String.Equals(BoundSessionId, sessionId, StringComparison.Ordinal) ||
            !String.Equals(BoundConversationId, conversation, StringComparison.Ordinal))
            throw TreeDriftAt("inspect binding");

        GeminiAppSurface surface = FindWindow();
        if (surface.ProcessId != BoundProcessId || surface.Handle != BoundWindowHandle)
            throw TreeDriftAt("inspect window identity");
        if (IsLoggedOut(surface.Elements))
            throw new GeminiAppFailure("logged_out", "Gemini App is signed out. Sign in to Gemini App, then retry.");
        if (HasApprovalDialog(surface.Elements))
            throw new GeminiAppFailure("approval_pending", "Gemini App has a pending dialog. Resolve it in the app, then retry.");
        if (!String.Equals(BoundAccountFingerprint, surface.AccountFingerprint, StringComparison.Ordinal))
            throw new GeminiAppFailure(
                "account_changed",
                "The signed-in Gemini account changed. Restore the original account, then retry.");

        // Wait polls and Read pass skipChatMode: the mode row is a
        // start-page control that unmounts during generation (v11 run:
        // every tolerated poll failed with [chat-mode rows=0]) and is
        // absent from a finished conversation view (v15 re-run: wait
        // settled, read failed [chat-mode rows=0]). Mode is verified at
        // bind, insert, and send, where the control exists.
        if (!skipChatMode)
            VerifyChatMode(surface.Elements);
        List<AutomationElement> histories = FindByClass(surface.Elements, "chat-history");
        List<AutomationElement> composers = FindComposer(surface.Elements);
        if (histories.Count != 1 || composers.Count != 1)
            throw TreeDriftAt("inspect histories=" + histories.Count + " composers=" + composers.Count);
        surface.History = histories[0];
        surface.Composer = composers[0];
        return surface;
    }

    private static Dictionary<string, object> Insert(Dictionary<string, object> request)
    {
        string tag = RequiredString(request, "tag");
        string prompt = RequiredString(request, "text");
        if (tag.Length > 128 || prompt.Length > 64 * 1024)
            throw new GeminiAppFailure("invalid_request", "Gemini helper prompt or tag exceeded its size limit.");
        // Type the prompt without its trailing line break. Bare Return
        // is this composer's Send key at any position - the v6 run's
        // 332-char prompt (last char '.', code 46, per the logging
        // below) left only its final line in the composer, because
        // every internal break sent what came before it. TypeText
        // types breaks as Shift+Return; the trim stays regardless, so
        // Send remains its own step, as designed.
        int lastChar = prompt.Length > 0 ? prompt[prompt.Length - 1] : -1;

        int attempts = 0;
        string lastFailure = "";
        string stage = "inspect";
        while (true)
        {
            attempts++;
            LastInsertCensus = "";
            stage = "inspect";
            try
            {
                GeminiAppSurface surface = InspectBoundSurface(request);
                stage = "validate";
                if (FindButtons(surface.Elements, "Stop response").Count != 0)
                    throw new GeminiAppFailure("busy", "Gemini App is already generating a response.");
                if (InsertedTag != null || ActiveTag != null && !ActiveTurnSettled)
                    throw new GeminiAppFailure("busy", "Gemini App already has an unresolved prompt.");

                string current = ReadComposer(surface.Composer);
                if (!IsComposerEmpty(surface.Composer, current) &&
                    !String.Equals(current.Trim(), Marker, StringComparison.Ordinal))
                    throw SurfaceNotPreparedWhy(
                        "Composer held " + current.Length + " chars: " + DescribeText(current) +
                        " (not empty, not the prepared marker).");
                int existingTurns = CountTurnGroups(surface.History);
                if (ActiveTag == null && existingTurns != 0)
                    throw SurfaceNotPreparedWhy(
                        "History already holds " + existingTurns + " turn groups (chat is not blank).");
                object pattern;
                if (!surface.Composer.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
                    throw TreeDrift();
                stage = "activate";
                if (!ActivateForInsert(surface))
                    throw new GeminiAppFailure(
                        "delivery_unconfirmed",
                        "Gemini App window did not come to the front, so no text was typed. Bring the Gemini window forward, then retry.");
                stage = "type";
                TypeText(prompt.TrimEnd('\r', '\n'));
                stage = "verify";
                if (!WaitForComposerMatch(surface.Composer, prompt))
                {
                    string readBack = ReadComposer(surface.Composer);
                    lastFailure = "Gemini App did not confirm the inserted prompt. Composer read-back was " +
                        readBack.Length + " chars: " + DescribeText(readBack) +
                        " Prompt was " + prompt.Length + " chars, last char code " + lastChar + "." +
                        " Inspect the composer before retrying.";
                    LastInsertCensus = CaptureInsertCensus(stage);
                }
                else
                {
                    InsertedTag = tag;
                    InsertedPrompt = prompt;
                    return new Dictionary<string, object>
                    {
                        { "conversation", BoundConversationId },
                        { "tag", tag },
                        { "inserted", true },
                        { "promptChars", prompt.Length },
                        { "promptLastChar", lastChar },
                        { "attempts", attempts }
                    };
                }
            }
            catch (GeminiAppFailure failure)
            {
                if (!String.Equals(failure.Code, "tree_drift", StringComparison.Ordinal))
                    throw;
                lastFailure = failure.Message;
                LastInsertCensus = CaptureInsertCensus(stage);
            }
            catch (Exception ex)
            {
                lastFailure = ex.GetType().Name;
                LastInsertCensus = CaptureInsertCensus(stage);
            }
            if (attempts > 10)
                throw new GeminiAppFailure(
                    "tree_drift",
                    "Gemini App UI Automation tree changed or is ambiguous. No fallback action was attempted."
                    + " Insert attempts=" + attempts + ", insert census: " + LastInsertCensus
                    + ", last failure: " + lastFailure + ".");
            System.Threading.Thread.Sleep(1000);
        }
    }

    private static string CaptureInsertCensus(string stage)
    {
        try
        {
            AutomationElementCollection elements = null;
            try
            {
                if (BoundWindowHandle != IntPtr.Zero)
                {
                    AutomationElement root = AutomationElement.FromHandle(BoundWindowHandle);
                    if (root != null)
                        elements = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
                }
            }
            catch (Exception)
            {
                elements = null;
            }
            if (elements == null)
                return "stage=" + stage + ", unavailable";

            List<AutomationElement> histories = FindByClass(elements, "chat-history");
            List<AutomationElement> composers = FindComposer(elements);
            int stopButtons = FindButtons(elements, "Stop response").Count;
            List<AutomationElement> modeRows = FindByClass(elements, "gem-segmented-button-row");
            string chatState = "missing";
            string taskState = "missing";
            if (modeRows.Count == 1)
            {
                AutomationElementCollection modeButtons = modeRows[0].FindAll(
                    TreeScope.Children,
                    new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                foreach (AutomationElement button in modeButtons)
                {
                    TogglePattern toggle = TryTogglePattern(button);
                    string label = button.Current.Name.Trim();
                    string state = toggle == null ? "no-toggle" : toggle.Current.ToggleState.ToString();
                    if (label.Equals("Chat", StringComparison.OrdinalIgnoreCase))
                        chatState = state;
                    else if (label.Equals("Task", StringComparison.OrdinalIgnoreCase))
                        taskState = state;
                }
            }
            bool composerBlank = false;
            string composerName = "missing";
            int composerLength = -1;
            string composerText = "";
            if (composers.Count == 1)
            {
                composerName = composers[0].Current.Name ?? "";
                composerBlank = composers[0].Current.ClassName != null &&
                    composers[0].Current.ClassName.IndexOf("ql-blank", StringComparison.OrdinalIgnoreCase) >= 0;
                try
                {
                    string value = ReadComposer(composers[0]);
                    composerLength = value.Length;
                    composerText = DescribeText(value);
                }
                catch (Exception ex)
                {
                    composerText = "<" + ex.GetType().Name + ">";
                }
            }
            int turnGroups = histories.Count == 1 ? CountTurnGroups(histories[0]) : -1;
            bool foregroundMatches = GetForegroundWindow() == BoundWindowHandle;
            return "stage=" + stage + ", elements=" + elements.Count
                + ", histories=" + histories.Count + ", composers=" + composers.Count
                + ", composerBlank=" + composerBlank + ", composerName=" + DescribeText(composerName)
                + ", composerLen=" + composerLength + ", composerText=" + composerText
                + ", stopButtons=" + stopButtons + ", chatModeRows=" + modeRows.Count
                + ", chat=" + chatState + ", task=" + taskState
                + ", turnGroups=" + turnGroups + ", foreground=" + foregroundMatches;
        }
        catch (Exception ex)
        {
            return "stage=" + stage + ", census failed: " + ex.GetType().Name;
        }
    }

    private static Dictionary<string, object> Send(Dictionary<string, object> request)
    {
        GeminiAppSurface surface = InspectBoundSurface(request);
        string tag = RequiredString(request, "tag");
        if (!String.Equals(tag, InsertedTag, StringComparison.Ordinal) ||
            String.IsNullOrEmpty(InsertedPrompt) ||
            !ComposerTextEquals(ReadComposer(surface.Composer), InsertedPrompt))
            throw new GeminiAppFailure(
                "delivery_unconfirmed",
                "Gemini App composer changed after insertion. No Send action was invoked.");

        List<AutomationElement> sendButtons = FindNamedButtons(
            surface.Elements,
            new[] { "Send message", "Send" });
        if (sendButtons.Count != 1)
            throw TreeDrift();
        object pattern;
        if (!sendButtons[0].Current.IsEnabled ||
            !sendButtons[0].TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
            throw TreeDrift();

        try
        {
            ((InvokePattern)pattern).Invoke();
        }
        catch (Exception)
        {
            throw new GeminiAppFailure(
                "delivery_unconfirmed",
                "Gemini App did not confirm the Send action. Inspect the conversation before retrying.");
        }

        ActiveTag = tag;
        ActiveTurnSettled = false;
        InsertedTag = null;
        InsertedPrompt = null;
        return new Dictionary<string, object>
        {
            { "conversation", BoundConversationId },
            { "tag", tag },
            { "sent", true }
        };
    }

    private static Dictionary<string, object> Wait(Dictionary<string, object> request)
    {
        string tag = RequiredString(request, "tag");
        if (!String.Equals(tag, ActiveTag, StringComparison.Ordinal))
            throw TreeDrift();
        int timeoutMs = IntValue(request, "timeoutMs", 30 * 60 * 1000);
        if (timeoutMs < 1000 || timeoutMs > 30 * 60 * 1000)
            throw new GeminiAppFailure("invalid_request", "Gemini helper wait timeout is outside the supported range.");

        Stopwatch deadline = Stopwatch.StartNew();
        string previous = null;
        int stableCount = 0;
        int transientFailures = 0;
        int toleratedTotal = 0;
        string lastStage = "inspect";
        string lastFailure = "";
        int pollCount = 0;
        string lastPollNote = "none";
        while (deadline.ElapsedMilliseconds < timeoutMs)
        {
            bool settled;
            try
            {
                settled = PollResponseOnce(request, tag, ref previous, ref stableCount, ref lastStage, ref lastPollNote);
                pollCount++;
                transientFailures = 0;
            }
            catch (GeminiAppFailure failure)
            {
                // Security and state failures (account_changed,
                // logged_out, approval_pending) and ambiguous user
                // turns still fail instantly. A tree_drift inside a
                // poll, though, is usually the app mid-rebuild while
                // it streams - the v8 run died to one deliberate
                // ambiguity check tripping on churn. Drift that
                // PERSISTS is the real signal, so tree_drift joins
                // the transient budget and the deadline judges. Read
                // still re-checks the settled tree with zero
                // tolerance before returning any text.
                if (!String.Equals(failure.Code, "tree_drift", StringComparison.Ordinal))
                    throw;
                lastFailure = failure.Message;
                transientFailures++;
                toleratedTotal++;
                if (transientFailures > 10)
                    throw WaitDrift(toleratedTotal, lastStage, lastFailure);
                previous = null;
                stableCount = 0;
                System.Threading.Thread.Sleep(1000);
                continue;
            }
            catch (Exception ex)
            {
                // The tree churns while Gemini streams: elements are
                // rebuilt under the walk and reads go stale mid-poll.
                // One transient automation failure is weather, not
                // drift - the v7 run died to a single one. Tolerate a
                // bounded run of them; past that, call it drift.
                lastFailure = ex.GetType().Name;
                transientFailures++;
                toleratedTotal++;
                if (transientFailures > 10)
                    throw WaitDrift(toleratedTotal, lastStage, lastFailure);
                previous = null;
                stableCount = 0;
                System.Threading.Thread.Sleep(1000);
                continue;
            }
            if (settled)
            {
                ActiveTurnSettled = true;
                return new Dictionary<string, object>
                {
                    { "conversation", BoundConversationId },
                    { "tag", tag },
                    { "settled", true },
                    { "toleratedFailures", toleratedTotal },
                    { "polls", pollCount },
                    { "lastPoll", lastPollNote }
                };
            }
            System.Threading.Thread.Sleep(1000);
        }
        throw new GeminiAppFailure(
            "timeout",
            "Gemini App did not finish the response before the wait deadline."
            + " Polls=" + pollCount + ", toleratedFailures=" + toleratedTotal
            + ". Last poll: " + lastPollNote + ".");
    }

    private static bool PollResponseOnce(
        Dictionary<string, object> request,
        string tag,
        ref string previous,
        ref int stableCount,
        ref string stage,
        ref string pollNote)
    {
        stage = "inspect";
        GeminiAppSurface surface = InspectBoundSurface(request, true);
        stage = "stop-check";
        List<AutomationElement> stopButtons = FindButtons(surface.Elements, "Stop response");
        if (stopButtons.Count > 1)
            throw TreeDriftAt("stop-buttons=" + stopButtons.Count);
        if (stopButtons.Count == 0)
        {
            stage = "read-segments";
            List<string> segments = ReadAssistantSegments(surface.History, tag);
            string current = String.Concat(segments);
            bool equalToPrevious = !String.IsNullOrWhiteSpace(current) &&
                String.Equals(current, previous, StringComparison.Ordinal);
            if (equalToPrevious)
                stableCount++;
            else
                stableCount = 0;
            pollNote = "read: textLen=" + current.Length + ", equalToPrevious=" + equalToPrevious
                + ", segments=" + segments.Count + ", text=" + DescribeText(current)
                + (segments.Count == 0 ? ", reader: " + LastReaderCensus : "");
            previous = current;
            return stableCount >= 1;
        }
        pollNote = "busy: stop button present";
        previous = null;
        stableCount = 0;
        return false;
    }

    private static Dictionary<string, object> Read(Dictionary<string, object> request)
    {
        string tag = RequiredString(request, "tag");
        if (!String.Equals(tag, ActiveTag, StringComparison.Ordinal) || !ActiveTurnSettled)
            throw new GeminiAppFailure(
                "busy",
                "Gemini App response has not settled. No partial reply was returned.");

        int attempts = 0;
        string lastFailure = "";
        while (true)
        {
            attempts++;
            LastReaderCensus = "";
            try
            {
                GeminiAppSurface surface = InspectBoundSurface(request, true);
                List<AutomationElement> stopButtons = FindButtons(surface.Elements, "Stop response");
                if (stopButtons.Count != 0)
                    throw new GeminiAppFailure("busy", "Gemini App is still generating a response.");
                List<string> segments = ReadAssistantSegments(surface.History, tag);
                if (segments.Count == 0 || String.IsNullOrWhiteSpace(String.Concat(segments)))
                {
                    lastFailure = "reader returned no segments";
                }
                else
                {
                    return new Dictionary<string, object>
                    {
                        { "conversation", BoundConversationId },
                        { "tag", tag },
                        { "segments", segments },
                        { "attempts", attempts }
                    };
                }
            }
            catch (GeminiAppFailure failure)
            {
                if (!String.Equals(failure.Code, "tree_drift", StringComparison.Ordinal))
                    throw;
                lastFailure = failure.Message;
            }
            catch (Exception ex)
            {
                lastFailure = ex.GetType().Name;
            }
            if (attempts > 10)
                throw new GeminiAppFailure(
                    "tree_drift",
                    "Gemini App UI Automation tree changed or is ambiguous. No fallback action was attempted."
                    + " Read attempts=" + attempts + ", reader: " + LastReaderCensus
                    + ", last failure: " + lastFailure + ".");
            System.Threading.Thread.Sleep(1000);
        }
    }

    private static GeminiAppSurface FindWindow()
    {
        Process[] processes = Process.GetProcessesByName("Gemini");
        List<Process> windows = new List<Process>();
        foreach (Process process in processes)
        {
            try
            {
                if (!process.HasExited && process.MainWindowHandle != IntPtr.Zero)
                    windows.Add(process);
            }
            catch (InvalidOperationException)
            {
            }
        }
        if (windows.Count == 0)
        {
            DisposeAll(processes);
            throw new GeminiAppFailure("app_not_running", "Gemini App is not running. Open Gemini App and retry.");
        }
        if (windows.Count != 1)
        {
            DisposeAll(processes);
            throw new GeminiAppFailure("ambiguous_window", "More than one Gemini App window is open. Leave exactly one open and retry.");
        }

        Process target = windows[0];
        int processId = target.Id;
        IntPtr handle = target.MainWindowHandle;
        string executable;
        try
        {
            executable = target.MainModule.FileName;
        }
        catch (Exception)
        {
            DisposeAll(processes);
            throw TreeDriftAt("window executable");
        }
        DisposeAll(processes);
        if (!String.Equals(Path.GetFileName(executable), "Gemini.exe", StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(
                FileVersionInfo.GetVersionInfo(executable).CompanyName,
                "Google LLC",
                StringComparison.OrdinalIgnoreCase))
            throw new GeminiAppFailure("tree_drift", "The target window is not the Gemini Windows app.");

        AutomationElement root;
        AutomationElementCollection elements;
        try
        {
            root = AutomationElement.FromHandle(handle);
            if (root == null ||
                !String.Equals(root.Current.ClassName, "Chrome_WidgetWin_1", StringComparison.Ordinal) ||
                !String.Equals(root.Current.Name, "Gemini", StringComparison.Ordinal))
                throw TreeDriftAt("window root");
            elements = root.FindAll(TreeScope.Descendants, Condition.TrueCondition);
        }
        catch (GeminiAppFailure)
        {
            throw;
        }
        catch (Exception)
        {
            throw TreeDriftAt("window tree");
        }

        string accountFingerprint = ReadAccountFingerprint(elements);
        return new GeminiAppSurface
        {
            ProcessId = processId,
            Handle = handle,
            Elements = elements,
            AccountFingerprint = accountFingerprint
        };
    }

    private static void DisposeAll(IEnumerable<Process> processes)
    {
        foreach (Process process in processes)
            process.Dispose();
    }

    private static string ReadAccountFingerprint(AutomationElementCollection elements)
    {
        List<AutomationElement> switches = FindByClass(elements, "account-switcher-trigger");
        if (switches.Count != 1 || String.IsNullOrWhiteSpace(switches[0].Current.Name))
        {
            if (IsLoggedOut(elements))
                throw new GeminiAppFailure("logged_out", "Gemini App is signed out. Sign in to Gemini App, then retry.");
            throw TreeDriftAt("account-switcher count=" + switches.Count);
        }
        using (SHA256 sha = SHA256.Create())
        {
            byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(switches[0].Current.Name));
            return BitConverter.ToString(digest).Replace("-", "").ToLowerInvariant();
        }
    }

    private static bool IsLoggedOut(AutomationElementCollection elements)
    {
        for (int i = 0; i < elements.Count; i++)
        {
            AutomationElement element = elements[i];
            if (element.Current.ControlType != ControlType.Button)
                continue;
            string name = element.Current.Name.Trim();
            if (name.Equals("Sign in", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("Sign in to Gemini", StringComparison.OrdinalIgnoreCase) ||
                name.Equals("Continue with Google", StringComparison.OrdinalIgnoreCase))
                return true;
        }
        return false;
    }

    private static bool HasApprovalDialog(AutomationElementCollection elements)
    {
        for (int i = 0; i < elements.Count; i++)
        {
            if (elements[i].Current.ControlType == ControlType.Window)
                return true;
        }
        return false;
    }

    private static void VerifyChatMode(AutomationElementCollection elements)
    {
        List<AutomationElement> rows = FindByClass(elements, "gem-segmented-button-row");
        if (rows.Count != 1)
            throw TreeDriftAt("chat-mode rows=" + rows.Count);
        AutomationElementCollection buttons = rows[0].FindAll(
            TreeScope.Children,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
        int chatCount = 0;
        int taskCount = 0;
        foreach (AutomationElement button in buttons)
        {
            TogglePattern toggle = TryTogglePattern(button);
            if (toggle == null)
                throw TreeDriftAt("chat-mode toggle missing");
            string label = button.Current.Name.Trim();
            bool selected = toggle.Current.ToggleState == ToggleState.On;
            if (label.Equals("Chat", StringComparison.OrdinalIgnoreCase))
            {
                chatCount++;
                if (!selected)
                    throw SurfaceNotPreparedWhy("Chat mode is not selected.");
            }
            else if (label.Equals("Task", StringComparison.OrdinalIgnoreCase))
            {
                taskCount++;
                if (selected)
                    throw SurfaceNotPreparedWhy("Task mode is selected instead of Chat.");
            }
        }
        if (chatCount != 1 || taskCount != 1)
            throw TreeDriftAt("chat-mode chat=" + chatCount + " task=" + taskCount);
    }

    private static int CountTurnGroups(AutomationElement history)
    {
        AutomationElementCollection groups = history.FindAll(
            TreeScope.Descendants,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Group));
        int count = 0;
        for (int i = 0; i < groups.Count; i++)
        {
            string label = groups[i].Current.Name.Trim();
            if (UserLabels.Contains(label) || AssistantLabels.Contains(label))
                count++;
        }
        return count;
    }

    private static List<AutomationElement> FindByClass(
        AutomationElementCollection elements,
        string classToken)
    {
        List<AutomationElement> matches = new List<AutomationElement>();
        for (int i = 0; i < elements.Count; i++)
        {
            if (elements[i].Current.ClassName.IndexOf(classToken, StringComparison.OrdinalIgnoreCase) >= 0)
                matches.Add(elements[i]);
        }
        return matches;
    }

    private static List<AutomationElement> FindComposer(AutomationElementCollection elements)
    {
        List<AutomationElement> matches = new List<AutomationElement>();
        for (int i = 0; i < elements.Count; i++)
        {
            AutomationElement element = elements[i];
            if (element.Current.ControlType == ControlType.Edit &&
                element.Current.ClassName.IndexOf("ql-editor", StringComparison.OrdinalIgnoreCase) >= 0)
                matches.Add(element);
        }
        return matches;
    }

    private static List<AutomationElement> FindButtons(
        AutomationElementCollection elements,
        string label)
    {
        List<AutomationElement> matches = new List<AutomationElement>();
        for (int i = 0; i < elements.Count; i++)
        {
            AutomationElement element = elements[i];
            if (element.Current.ControlType == ControlType.Button &&
                String.Equals(element.Current.Name.Trim(), label, StringComparison.OrdinalIgnoreCase) &&
                !element.Current.IsOffscreen)
                matches.Add(element);
        }
        return matches;
    }

    private static List<AutomationElement> FindNamedButtons(
        AutomationElementCollection elements,
        IEnumerable<string> labels)
    {
        HashSet<string> accepted = new HashSet<string>(labels, StringComparer.OrdinalIgnoreCase);
        List<AutomationElement> matches = new List<AutomationElement>();
        for (int i = 0; i < elements.Count; i++)
        {
            AutomationElement element = elements[i];
            if (element.Current.ControlType == ControlType.Button &&
                accepted.Contains(element.Current.Name.Trim()) &&
                !element.Current.IsOffscreen)
                matches.Add(element);
        }
        return matches;
    }

    private static int IntValue(Dictionary<string, object> request, string key, int fallback)
    {
        object value;
        if (!request.TryGetValue(key, out value) || value == null)
            return fallback;
        int result;
        if (!Int32.TryParse(Convert.ToString(value, CultureInfo.InvariantCulture), out result))
            throw new GeminiAppFailure("invalid_request", "Gemini helper request contained an invalid number.");
        return result;
    }

    private static List<string> ReadAssistantSegments(AutomationElement history, string tag)
    {
        List<AutomationElement> groups = new List<AutomationElement>();
        Walk(history, groups);
        string begin = "ORCA-BEGIN-" + tag;
        string end = "ORCA-END-" + tag;

        int groupTotal = 0;
        int userLabelCount = 0;
        int userMarkerCount = 0;
        int assistantLabelCount = 0;
        int beginGroupCount = 0;
        int endGroupCount = 0;
        var namesSeen = new List<string>();
        List<ReaderGroup> records = new List<ReaderGroup>();
        for (int i = 0; i < groups.Count; i++)
        {
            AutomationElement g = groups[i];
            if (g.Current.ControlType != ControlType.Group)
                continue;
            groupTotal++;
            string n = g.Current.Name == null ? "" : g.Current.Name.Trim();
            if (UserLabels.Contains(n))
                userLabelCount++;
            if (AssistantLabels.Contains(n))
                assistantLabelCount++;
            if (n.Length > 0 && !namesSeen.Contains(n) && namesSeen.Count < 8)
                namesSeen.Add(n.Length > 40 ? n.Substring(0, 40) : n);
            List<string> segments = ReadOrderedTextChildren(g);
            string text = String.Concat(segments);
            bool hasBegin = text.IndexOf(begin, StringComparison.Ordinal) >= 0;
            bool hasEnd = text.IndexOf(end, StringComparison.Ordinal) >= 0;
            if (hasBegin)
            {
                beginGroupCount++;
                if (UserLabels.Contains(n))
                    userMarkerCount++;
            }
            if (hasEnd)
                endGroupCount++;
            records.Add(new ReaderGroup
            {
                Element = g,
                Segments = segments,
                HasBegin = hasBegin,
                HasEnd = hasEnd
            });
        }
        LastReaderCensus = "groups=" + groupTotal + ", userLabel=" + userLabelCount
            + ", userMarker=" + userMarkerCount + ", assistantLabel=" + assistantLabelCount
            + ", beginGroups=" + beginGroupCount + ", endGroups=" + endGroupCount
            + ", names=[" + String.Join(" | ", namesSeen.ToArray()) + "]";

        // A container group aggregates every turn under it, markers included.
        // Keep only the innermost marker-bearing groups so matching lands on
        // the actual turn elements rather than an ancestor container.
        for (int i = 0; i < records.Count; i++)
        {
            if (!records[i].HasBegin && !records[i].HasEnd)
                continue;
            for (int j = 0; j < records.Count; j++)
            {
                if (i == j || (!records[j].HasBegin && !records[j].HasEnd))
                    continue;
                if (IsDescendantOf(records[j].Element, records[i].Element))
                {
                    records[i].HasMarkerDescendant = true;
                    break;
                }
            }
        }
        List<ReaderGroup> turns = new List<ReaderGroup>();
        for (int i = 0; i < records.Count; i++)
        {
            if ((records[i].HasBegin || records[i].HasEnd) && !records[i].HasMarkerDescendant)
                turns.Add(records[i]);
        }

        int userIndex = -1;
        for (int i = 0; i < turns.Count; i++)
        {
            if (!turns[i].HasBegin)
                continue;
            userIndex = i;
            break;
        }
        if (userIndex < 0)
            return new List<string>();

        int completeIndex = -1;
        bool sawEndlessBegin = false;
        for (int i = userIndex + 1; i < turns.Count; i++)
        {
            ReaderGroup candidate = turns[i];
            if (!candidate.HasBegin)
                continue;
            if (sawEndlessBegin)
                throw new GeminiAppFailure(
                    "tree_drift",
                    "Gemini App turn order changed before the assistant reply was read.");
            if (candidate.HasEnd)
            {
                completeIndex = i;
                break;
            }
            // BEGIN without END is a half-streamed reply; keep polling.
            sawEndlessBegin = true;
        }
        if (completeIndex < 0)
            return new List<string>();

        for (int i = completeIndex + 1; i < turns.Count; i++)
        {
            if (turns[i].HasBegin)
                throw new GeminiAppFailure(
                    "delivery_unconfirmed",
                    "Gemini App did not expose one unambiguous user turn for this prompt.");
        }
        List<string> replySegments = turns[completeIndex].Segments;
        if (replySegments.Count == 0 || String.IsNullOrWhiteSpace(String.Concat(replySegments)))
            return new List<string>();
        return replySegments;
    }

    private static bool IsDescendantOf(AutomationElement element, AutomationElement ancestor)
    {
        AutomationElement parent = TreeWalker.ControlViewWalker.GetParent(element);
        while (parent != null)
        {
            if (parent.Equals(ancestor))
                return true;
            parent = TreeWalker.ControlViewWalker.GetParent(parent);
        }
        return false;
    }

    private static void Walk(AutomationElement parent, List<AutomationElement> output)
    {
        AutomationElement child = TreeWalker.ControlViewWalker.GetFirstChild(parent);
        while (child != null)
        {
            output.Add(child);
            Walk(child, output);
            child = TreeWalker.ControlViewWalker.GetNextSibling(child);
        }
    }

    private static List<string> ReadOrderedTextChildren(AutomationElement root)
    {
        List<string> segments = new List<string>();
        ReadOrderedTextChildren(root, true, segments);
        return segments;
    }

    private static void ReadOrderedTextChildren(
        AutomationElement element,
        bool isRoot,
        List<string> segments)
    {
        if (!isRoot && IsBanner(element))
            return;

        AutomationElement child = TreeWalker.ControlViewWalker.GetFirstChild(element);
        if (child == null)
        {
            if (element.Current.ControlType == ControlType.Text)
            {
                string value = element.Current.Name;
                if (!String.IsNullOrEmpty(value))
                    segments.Add(value);
            }
            else if (element.Current.ControlType == ControlType.Edit)
            {
                string value = ReadComposer(element);
                if (!String.IsNullOrEmpty(value))
                    segments.Add(value);
            }
            return;
        }

        while (child != null)
        {
            ReadOrderedTextChildren(child, false, segments);
            child = TreeWalker.ControlViewWalker.GetNextSibling(child);
        }
    }

    private static bool IsBanner(AutomationElement element)
    {
        string className = element.Current.ClassName ?? "";
        string automationId = element.Current.AutomationId ?? "";
        return className.IndexOf("banner", StringComparison.OrdinalIgnoreCase) >= 0 ||
               automationId.IndexOf("banner", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    private static TogglePattern TryTogglePattern(AutomationElement element)
    {
        object pattern;
        return element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)
            ? pattern as TogglePattern
            : null;
    }

    private static string ReadComposer(AutomationElement composer)
    {
        object pattern;
        if (composer.TryGetCurrentPattern(ValuePattern.Pattern, out pattern))
            return ((ValuePattern)pattern).Current.Value ?? "";
        TextPattern text = null;
        if (composer.TryGetCurrentPattern(TextPattern.Pattern, out pattern))
            text = pattern as TextPattern;
        if (text != null)
            return text.DocumentRange.GetText(-1) ?? "";
        throw TreeDrift();
    }

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    private static bool ActivateForInsert(GeminiAppSurface surface)
    {
        // A background ValuePattern.SetValue on this Quill composer no-ops:
        // the December 25 retest read back the empty placeholder
        // ("Ask Gemini\n", 11 chars) after a write that reported no error.
        // Bring the app forward and give the composer keyboard focus first,
        // the same conditions a person typing would give it.
        SetForegroundWindow(surface.Handle);
        try
        {
            surface.Composer.SetFocus();
        }
        catch (Exception)
        {
            throw new GeminiAppFailure(
                "delivery_unconfirmed",
                "Gemini App composer could not take focus. Bring the Gemini window to the front, then retry.");
        }
        Thread.Sleep(250);
        return GetForegroundWindow() == surface.Handle;
    }

    private const uint InputKeyboard = 1;
    private const uint KeyeventfKeyup = 0x0002;
    private const uint KeyeventfUnicode = 0x0004;
    private const ushort VkReturn = 0x0D;
    private const ushort VkShift = 0x10;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint Type;
        public InputUnion Union;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion
    {
        [FieldOffset(0)]
        public MOUSEINPUT Mouse;
        [FieldOffset(0)]
        public KEYBDINPUT Keyboard;
        [FieldOffset(0)]
        public HARDWAREINPUT Hardware;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int X;
        public int Y;
        public uint MouseData;
        public uint Flags;
        public uint Time;
        public IntPtr ExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT
    {
        public uint Msg;
        public ushort ParamL;
        public ushort ParamH;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort VirtualKey;
        public ushort ScanCode;
        public uint Flags;
        public uint Time;
        public IntPtr ExtraInfo;
    }

    private static INPUT KeyEvent(ushort virtualKey, ushort scanCode, bool keyUp, bool unicode)
    {
        uint flags = 0;
        if (unicode)
            flags |= KeyeventfUnicode;
        if (keyUp)
            flags |= KeyeventfKeyup;
        return new INPUT
        {
            Type = InputKeyboard,
            Union = new InputUnion
            {
                Keyboard = new KEYBDINPUT
                {
                    VirtualKey = virtualKey,
                    ScanCode = scanCode,
                    Flags = flags,
                    Time = 0,
                    ExtraInfo = IntPtr.Zero
                }
            }
        };
    }

    private static void TypeText(string text)
    {
        // ValuePattern.SetValue does not commit on this Quill composer in
        // any state tried (Dec 25: one byte-exact-era landing, then two
        // runs that read back the empty placeholder). Typing mirrors the
        // manual probes that landed six of six on this app the same day.
        // Typing is paced in small chunks: the v4 run's single full-speed
        // batch landed 69 of ~113 chars and the app dropped the tail.
        // Line breaks are typed as Shift+Return chords, never bare
        // Return: bare Return sends the message in this composer, at
        // any position (v6 run: a 332-char prompt left only its last
        // 52-char line in the composer; every internal break had sent
        // what came before it).
        // The normalized read-back check after typing is the proof the
        // text arrived; a short or garbled landing fails closed.
        string normalized = (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n");
        List<INPUT> events = new List<INPUT>();
        foreach (char c in normalized)
        {
            if (c == '\n')
            {
                events.Add(KeyEvent(VkShift, 0, false, false));
                events.Add(KeyEvent(VkReturn, 0, false, false));
                events.Add(KeyEvent(VkReturn, 0, true, false));
                events.Add(KeyEvent(VkShift, 0, true, false));
            }
            else
            {
                events.Add(KeyEvent(0, c, false, true));
                events.Add(KeyEvent(0, c, true, true));
            }
        }
        if (events.Count == 0)
            return;
        int chunkSize = 16;
        for (int offset = 0; offset < events.Count; offset += chunkSize)
        {
            int count = Math.Min(chunkSize, events.Count - offset);
            INPUT[] chunk = events.GetRange(offset, count).ToArray();
            uint sent = SendInput((uint)count, chunk, Marshal.SizeOf(typeof(INPUT)));
            if (sent != (uint)count)
                throw new GeminiAppFailure(
                    "delivery_unconfirmed",
                    "Gemini App did not accept all typed input (accepted " + sent +
                    " of " + count + " events in the chunk at " + offset +
                    "). Inspect the composer before retrying.");
            if (offset + count < events.Count)
                Thread.Sleep(15);
        }
    }

    private static bool WaitForComposerMatch(AutomationElement composer, string expected)
    {
        // Typed text lands asynchronously in this editor: the v4 run
        // read back the first 69 of ~113 chars with the tail missing.
        // Poll until the normalized text matches or the window closes;
        // whatever is showing at the end is the caller's evidence.
        Stopwatch deadline = Stopwatch.StartNew();
        while (deadline.ElapsedMilliseconds < 3000)
        {
            if (ComposerTextEquals(ReadComposer(composer), expected))
                return true;
            Thread.Sleep(150);
        }
        return ComposerTextEquals(ReadComposer(composer), expected);
    }

    private static string NormalizeComposerText(string value)
    {
        if (value == null)
            return "";
        return value.Replace("\r\n", "\n").Replace("\r", "\n").TrimEnd();
    }

    private static bool ComposerTextEquals(string actual, string expected)
    {
        return String.Equals(
            NormalizeComposerText(actual),
            NormalizeComposerText(expected),
            StringComparison.Ordinal);
    }

    private static string DescribeText(string value)
    {
        string text = value ?? "";
        StringBuilder builder = new StringBuilder();
        foreach (char c in text)
        {
            if (builder.Length >= 120)
            {
                builder.Append("...");
                break;
            }
            if (c == '\r')
                builder.Append("\\r");
            else if (c == '\n')
                builder.Append("\\n");
            else if (c == '\t')
                builder.Append("\\t");
            else
                builder.Append(c);
        }
        return "\"" + builder + "\"";
    }

    private static bool IsComposerEmpty(AutomationElement composer, string value)
    {
        if (String.IsNullOrWhiteSpace(value))
            return true;
        return composer.Current.ClassName.IndexOf("ql-blank", StringComparison.OrdinalIgnoreCase) >= 0 &&
               String.Equals(composer.Current.Name.Trim(), "Enter a prompt for Gemini", StringComparison.Ordinal) &&
               String.Equals(value, "Ask Gemini\n", StringComparison.Ordinal);
    }

    private static string RequiredString(Dictionary<string, object> request, string key)
    {
        string value = StringValue(request, key);
        if (String.IsNullOrWhiteSpace(value))
            throw new GeminiAppFailure("invalid_request", "Gemini helper request omitted a required field.");
        return value;
    }

    private static string StringValue(Dictionary<string, object> request, string key)
    {
        object value;
        return request.TryGetValue(key, out value)
            ? Convert.ToString(value, CultureInfo.InvariantCulture)
            : null;
    }

    private static GeminiAppFailure SurfaceNotPrepared()
    {
        return new GeminiAppFailure(
            "surface_not_prepared",
            "Gemini App must show a blank Chat-mode chat with an empty composer or the prepared marker.");
    }

    private static GeminiAppFailure SurfaceNotPreparedWhy(string detail)
    {
        return new GeminiAppFailure(
            "surface_not_prepared",
            "Gemini App must show a blank Chat-mode chat with an empty composer or the prepared marker." +
            " Saw: " + detail);
    }

    private static GeminiAppFailure TreeDrift()
    {
        return new GeminiAppFailure(
            "tree_drift",
            "Gemini App UI Automation tree changed or is ambiguous. No fallback action was attempted.");
    }

    private static GeminiAppFailure TreeDriftAt(string tag)
    {
        return new GeminiAppFailure(
            "tree_drift",
            "Gemini App UI Automation tree changed or is ambiguous. No fallback action was attempted." +
            " [" + tag + "]");
    }

    private static GeminiAppFailure WaitDrift(int toleratedTotal, string lastStage, string lastFailure)
    {
        return new GeminiAppFailure(
            "tree_drift",
            "Gemini App UI Automation tree changed or is ambiguous. No fallback action was attempted." +
            " Wait tolerated " + toleratedTotal + " failed polls first; last failing stage: " +
            lastStage + "; last failure: " + lastFailure);
    }
}
