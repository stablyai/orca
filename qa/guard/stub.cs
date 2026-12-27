// Stand-in for gh and glab: reports a version, is never signed in, touches nothing.
class S { static int Main(string[] a) { if (a.Length > 0 && a[0] == "--version") { System.Console.WriteLine("qa-stub 0.0.0"); return 0; } System.Console.Error.WriteLine("You are not logged into any hosts (QA stub)."); return 1; } }
