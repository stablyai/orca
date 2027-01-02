using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

class CredTool {
  const uint CRED_TYPE_GENERIC = 1;
  const uint CRED_PERSIST_LOCAL_MACHINE = 2;
  const int ERROR_NOT_FOUND = 1168;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredRead(string target, uint type, uint flags, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWrite(ref CREDENTIAL credential, uint flags);

  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDelete(string target, uint type, uint flags);

  [DllImport("advapi32.dll", EntryPoint = "CredEnumerateW", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredEnumerate(string filter, uint flags, out uint count, out IntPtr credentialsPtr);

  [DllImport("advapi32.dll", SetLastError = true)]
  static extern void CredFree(IntPtr buffer);

  static int Main(string[] args) {
    if (args.Length < 1) { Console.Error.WriteLine("usage: cred read|write|delete|list"); return 1; }
    string cmd = args[0];
    if (cmd == "list") {
      uint count; IntPtr ptrs;
      if (!CredEnumerate(null, 0, out count, out ptrs)) {
        int err = Marshal.GetLastWin32Error();
        if (err == ERROR_NOT_FOUND) return 0;
        Console.Error.WriteLine("WIN32_ERROR " + err);
        return 3;
      }
      try {
        for (int i = 0; i < count; i++) {
          IntPtr p = Marshal.ReadIntPtr(ptrs, i * IntPtr.Size);
          var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
          Console.WriteLine((c.TargetName ?? "") + "\t" + c.Type + "\t" + (c.UserName ?? ""));
        }
      } finally { CredFree(ptrs); }
      return 0;
    }
    if (cmd == "read" && args.Length >= 2) {
      IntPtr ptr;
      if (!CredRead(args[1], CRED_TYPE_GENERIC, 0, out ptr)) {
        int err = Marshal.GetLastWin32Error();
        if (err == ERROR_NOT_FOUND) { Console.Error.WriteLine("NOT_FOUND"); return 2; }
        Console.Error.WriteLine("WIN32_ERROR " + err);
        return 3;
      }
      try {
        var c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
        byte[] blob = new byte[c.CredentialBlobSize];
        if (c.CredentialBlobSize > 0 && c.CredentialBlob != IntPtr.Zero) {
          Marshal.Copy(c.CredentialBlob, blob, 0, (int)c.CredentialBlobSize);
        }
        using (var stdout = Console.OpenStandardOutput()) { stdout.Write(blob, 0, blob.Length); }
      } finally { CredFree(ptr); }
      return 0;
    }
    if (cmd == "write" && args.Length >= 4) {
      byte[] blob = File.ReadAllBytes(args[3]);
      IntPtr buf = blob.Length > 0 ? Marshal.AllocHGlobal(blob.Length) : IntPtr.Zero;
      try {
        if (blob.Length > 0) Marshal.Copy(blob, 0, buf, blob.Length);
        var c = new CREDENTIAL {
          Flags = 0,
          Type = CRED_TYPE_GENERIC,
          TargetName = args[1],
          Comment = null,
          CredentialBlobSize = (uint)blob.Length,
          CredentialBlob = buf,
          Persist = CRED_PERSIST_LOCAL_MACHINE,
          AttributeCount = 0,
          Attributes = IntPtr.Zero,
          TargetAlias = null,
          UserName = args[2]
        };
        if (!CredWrite(ref c, 0)) {
          Console.Error.WriteLine("WIN32_ERROR " + Marshal.GetLastWin32Error());
          return 3;
        }
      } finally { if (buf != IntPtr.Zero) Marshal.FreeHGlobal(buf); }
      return 0;
    }
    if (cmd == "delete" && args.Length >= 2) {
      if (!CredDelete(args[1], CRED_TYPE_GENERIC, 0)) {
        int err = Marshal.GetLastWin32Error();
        if (err == ERROR_NOT_FOUND) return 0;
        Console.Error.WriteLine("WIN32_ERROR " + err);
        return 3;
      }
      return 0;
    }
    Console.Error.WriteLine("bad args");
    return 1;
  }
}
